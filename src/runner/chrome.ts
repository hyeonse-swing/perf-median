import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export interface ChromeDiscovery {
  chromePath: string | null;
  source: 'explicit' | 'env' | 'chrome-launcher' | 'playwright-cache' | 'missing';
}

const dynamicImport = new Function('s', 'return import(s)') as <T>(specifier: string) => Promise<T>;

function findPlaywrightChromium(env: NodeJS.ProcessEnv = process.env): string | null {
  const roots: string[] = [];
  if (env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== '0') {
    roots.push(env.PLAYWRIGHT_BROWSERS_PATH);
  }
  const home = homedir();
  if (process.platform === 'darwin') {
    roots.push(path.join(home, 'Library', 'Caches', 'ms-playwright'));
  } else if (process.platform === 'win32') {
    if (env.LOCALAPPDATA) roots.push(path.join(env.LOCALAPPDATA, 'ms-playwright'));
    roots.push(path.join(home, 'AppData', 'Local', 'ms-playwright'));
  } else {
    roots.push(path.join(home, '.cache', 'ms-playwright'));
  }

  for (const root of roots) {
    if (!existsSync(root)) continue;
    let entries: string[];
    try {
      entries = readdirSync(root)
        .filter(name => /^chromium-\d+$/.test(name))
        .sort()
        .reverse();
    } catch {
      continue;
    }
    for (const dir of entries) {
      const base = path.join(root, dir);
      const candidates =
        process.platform === 'darwin'
          ? [
              path.join(base, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
              path.join(base, 'chrome-mac-arm64', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
              path.join(base, 'chrome-mac', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
              path.join(base, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
            ]
          : process.platform === 'win32'
            ? [
                path.join(base, 'chrome-win64', 'chrome.exe'),
                path.join(base, 'chrome-win', 'chrome.exe'),
              ]
            : [
                path.join(base, 'chrome-linux64', 'chrome'),
                path.join(base, 'chrome-linux', 'chrome'),
              ];

      for (const candidate of candidates) {
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

export async function findChromeBinary(
  explicitPath?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ChromeDiscovery> {
  if (explicitPath) {
    if (!existsSync(explicitPath)) {
      throw new Error(`Explicit --chrome-path does not exist: ${explicitPath}`);
    }
    return { chromePath: path.resolve(explicitPath), source: 'explicit' };
  }

  if (env.CHROME_PATH && existsSync(env.CHROME_PATH)) {
    return { chromePath: path.resolve(env.CHROME_PATH), source: 'env' };
  }

  try {
    const launcher = await dynamicImport<{ Launcher?: { getInstallations?: () => string[] } }>('chrome-launcher');
    const installs = launcher.Launcher?.getInstallations?.() ?? [];
    const hit = installs.find(p => typeof p === 'string' && existsSync(p));
    if (hit) {
      return { chromePath: hit, source: 'chrome-launcher' };
    }
  } catch {
    // Fallback to Playwright cache below
  }

  const pw = findPlaywrightChromium(env);
  if (pw) {
    return { chromePath: pw, source: 'playwright-cache' };
  }

  return { chromePath: null, source: 'missing' };
}
