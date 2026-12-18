import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findChromeBinary } from '../dist/esm/index.js';

async function touchFile(filePath) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, '#!/bin/sh\nexit 0\n', 'utf8');
  return path.resolve(filePath);
}

function playwrightBinaryPath(root, revision, platform) {
  const base = path.join(root, `chromium-${revision}`);
  if (platform === 'darwin') {
    return path.join(
      base,
      'chrome-mac-arm64',
      'Google Chrome for Testing.app',
      'Contents',
      'MacOS',
      'Google Chrome for Testing',
    );
  }
  if (platform === 'win32') {
    return path.join(base, 'chrome-win64', 'chrome.exe');
  }
  return path.join(base, 'chrome-linux64', 'chrome');
}

test('findChromeBinary follows explicit > env > chrome-launcher > playwright-cache > missing order', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'perf-median-chrome-order-'));
  try {
    const explicitBin = await touchFile(path.join(base, 'bins', 'explicit-chrome'));
    const envBin = await touchFile(path.join(base, 'bins', 'env-chrome'));
    const launcherBin = await touchFile(path.join(base, 'bins', 'launcher-chrome'));
    const pwCache = path.join(base, 'pw-cache');
    const pwOlder = await touchFile(playwrightBinaryPath(pwCache, 999, process.platform));
    const pwNewer = await touchFile(playwrightBinaryPath(pwCache, 1200, process.platform));
    const emptyHome = path.join(base, 'empty-home');
    await mkdir(emptyHome, { recursive: true });

    const envWithAll = {
      CHROME_PATH: envBin,
      PLAYWRIGHT_BROWSERS_PATH: pwCache,
    };

    // 1. explicit beats env, chrome-launcher, and playwright-cache
    const rExplicit = await findChromeBinary(explicitBin, envWithAll, {
      getLauncherInstallations: () => [launcherBin],
      homeDir: emptyHome,
    });
    assert.deepEqual(rExplicit, { chromePath: explicitBin, source: 'explicit' });

    // Non-existent explicit path must throw
    await assert.rejects(
      () => findChromeBinary(path.join(base, 'does-not-exist'), envWithAll, { homeDir: emptyHome }),
      /Explicit --chrome-path does not exist/,
    );

    // 2. env (CHROME_PATH) beats chrome-launcher and playwright-cache
    const rEnv = await findChromeBinary(undefined, envWithAll, {
      getLauncherInstallations: () => [launcherBin],
      homeDir: emptyHome,
    });
    assert.deepEqual(rEnv, { chromePath: envBin, source: 'env' });

    // 3. chrome-launcher beats playwright-cache (and skips missing CHROME_PATH / missing launcher entries)
    const rLauncher = await findChromeBinary(
      undefined,
      { CHROME_PATH: path.join(base, 'missing-env-chrome'), PLAYWRIGHT_BROWSERS_PATH: pwCache },
      {
        getLauncherInstallations: () => [path.join(base, 'missing-launcher'), launcherBin],
        homeDir: emptyHome,
      },
    );
    assert.deepEqual(rLauncher, { chromePath: launcherBin, source: 'chrome-launcher' });

    // 4. playwright-cache fallback when chrome-launcher returns [] and picks highest numeric revision (1200 > 999)
    const rPlaywright = await findChromeBinary(
      undefined,
      { PLAYWRIGHT_BROWSERS_PATH: pwCache },
      {
        getLauncherInstallations: () => [],
        homeDir: emptyHome,
      },
    );
    assert.equal(rPlaywright.source, 'playwright-cache');
    assert.equal(rPlaywright.chromePath, pwNewer);
    assert.notEqual(rPlaywright.chromePath, pwOlder);

    // Also falls back to playwright-cache if chrome-launcher throws
    const rPlaywrightOnThrow = await findChromeBinary(
      undefined,
      { PLAYWRIGHT_BROWSERS_PATH: pwCache },
      {
        getLauncherInstallations: () => {
          throw new Error('launcher unavailable');
        },
        homeDir: emptyHome,
      },
    );
    assert.deepEqual(rPlaywrightOnThrow, { chromePath: pwNewer, source: 'playwright-cache' });

    // 5. missing when nothing exists anywhere
    const rMissing = await findChromeBinary(
      undefined,
      {},
      {
        getLauncherInstallations: () => [],
        homeDir: emptyHome,
      },
    );
    assert.deepEqual(rMissing, { chromePath: null, source: 'missing' });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('findChromeBinary discovers Playwright Chromium in standard OS cache directories (macOS, Linux, Windows)', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'perf-median-pw-os-'));
  try {
    // macOS: ~/Library/Caches/ms-playwright
    const macHome = path.join(base, 'mac-home');
    const macBin = await touchFile(
      playwrightBinaryPath(path.join(macHome, 'Library', 'Caches', 'ms-playwright'), 1169, 'darwin'),
    );
    const macRes = await findChromeBinary(
      undefined,
      {},
      {
        getLauncherInstallations: () => [],
        platform: 'darwin',
        homeDir: macHome,
      },
    );
    assert.deepEqual(macRes, { chromePath: macBin, source: 'playwright-cache' });

    // Linux: ~/.cache/ms-playwright and XDG_CACHE_HOME/ms-playwright
    const linuxHome = path.join(base, 'linux-home');
    const linuxBin = await touchFile(
      playwrightBinaryPath(path.join(linuxHome, '.cache', 'ms-playwright'), 1169, 'linux'),
    );
    const linuxRes = await findChromeBinary(
      undefined,
      {},
      {
        getLauncherInstallations: () => [],
        platform: 'linux',
        homeDir: linuxHome,
      },
    );
    assert.deepEqual(linuxRes, { chromePath: linuxBin, source: 'playwright-cache' });

    const xdgDir = path.join(base, 'xdg-cache');
    const xdgBin = await touchFile(
      playwrightBinaryPath(path.join(xdgDir, 'ms-playwright'), 1170, 'linux'),
    );
    const xdgRes = await findChromeBinary(
      undefined,
      { XDG_CACHE_HOME: xdgDir },
      {
        getLauncherInstallations: () => [],
        platform: 'linux',
        homeDir: linuxHome,
      },
    );
    assert.deepEqual(xdgRes, { chromePath: xdgBin, source: 'playwright-cache' });

    // Windows: %LOCALAPPDATA%\ms-playwright and ~/AppData/Local/ms-playwright
    const winHome = path.join(base, 'win-home');
    const localAppData = path.join(base, 'win-localappdata');
    const winBin = await touchFile(
      playwrightBinaryPath(path.join(localAppData, 'ms-playwright'), 1169, 'win32'),
    );
    const winRes = await findChromeBinary(
      undefined,
      { LOCALAPPDATA: localAppData },
      {
        getLauncherInstallations: () => [],
        platform: 'win32',
        homeDir: winHome,
      },
    );
    assert.deepEqual(winRes, { chromePath: winBin, source: 'playwright-cache' });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
