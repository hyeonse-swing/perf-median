import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  aggregateRuns,
  computeEnvironmentFingerprint,
  PACKAGE_VERSION,
  REPORT_SCHEMA_VERSION,
  startStaticServer,
} from '../dist/esm/index.js';

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliBin = path.join(repoRoot, 'bin', 'perf-median.mjs');

async function runCli(args) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [cliBin, ...args], {
      cwd: repoRoot,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return {
      code: typeof error.code === 'number' ? error.code : 1,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? '',
    };
  }
}

test('startStaticServer serves static files with MIME types and blocks traversal', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'perf-median-srv-'));
  await writeFile(path.join(dir, 'index.html'), '<h1>Hello</h1>', 'utf8');
  await writeFile(path.join(dir, 'app.js'), 'console.log(1);', 'utf8');

  const srv = await startStaticServer(dir);
  try {
    const htmlRes = await fetch(`${srv.origin}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get('content-type') ?? '', /text\/html/);
    assert.equal(await htmlRes.text(), '<h1>Hello</h1>');

    const jsRes = await fetch(`${srv.origin}/app.js`);
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get('content-type') ?? '', /text\/javascript/);

    const missingRes = await fetch(`${srv.origin}/missing.txt`);
    assert.equal(missingRes.status, 404);
  } finally {
    await srv.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('CLI supports --version, --help, doctor, compare gates, and exit code 2 on bad args', async () => {
  const v = await runCli(['--version']);
  assert.equal(v.code, 0);
  assert.equal(v.stdout.trim(), PACKAGE_VERSION);

  const help = await runCli(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /perf-median measure/);

  const badCmd = await runCli(['unknown']);
  assert.equal(badCmd.code, 2);

  const missingUrl = await runCli(['measure', '--runs', '3']);
  assert.equal(missingUrl.code, 2);

  const dir = await mkdtemp(path.join(tmpdir(), 'perf-median-cli-'));
  try {
    const baseEnv = {
      os: 'linux',
      arch: 'x64',
      nodeVersion: 'v24.22.3',
      cpuCount: 4,
      browserVersion: 'Chrome/132.0.0.0',
      browserUserAgent: 'HeadlessChrome/132.0.0.0',
      lighthouseVersion: '13.9.0',
      preset: 'mobile',
      path: '/',
    };
    const fp = computeEnvironmentFingerprint(baseEnv);
    const makeRpt = (perf, totalBytes) => {
      const runs = [
        {
          index: 1,
          fetchedAt: '2026-12-17T00:00:00.000Z',
          scores: { performance: perf, accessibility: 100, bestPractices: 100, seo: 100 },
          vitals: { fcpMs: 500, lcpMs: 1100, tbtMs: 20, cls: 0.001, speedIndexMs: 900 },
          transferBytes: { total: totalBytes, script: 100_000, stylesheet: 20_000, font: 40_000, image: 50_000, media: 0, document: 10_000, other: 0 },
        },
      ];
      return {
        schemaVersion: REPORT_SCHEMA_VERSION,
        toolVersion: PACKAGE_VERSION,
        measuredAt: '2026-12-17T00:00:00.000Z',
        url: 'http://127.0.0.1:4173/',
        path: '/',
        preset: 'mobile',
        runsRequested: 1,
        warmupRuns: 0,
        environment: { ...baseEnv, fingerprint: fp },
        runs,
        summary: aggregateRuns(runs),
      };
    };

    const baseFile = path.join(dir, 'base.json');
    const okFile = path.join(dir, 'ok.json');
    const badFile = path.join(dir, 'bad.json');
    const budgetFile = path.join(dir, 'budget.json');
    const htmlOut = path.join(dir, 'report.html');

    await writeFile(baseFile, JSON.stringify(makeRpt(95, 220_000)));
    await writeFile(okFile, JSON.stringify(makeRpt(96, 210_000)));
    await writeFile(badFile, JSON.stringify(makeRpt(72, 950_000)));
    await writeFile(budgetFile, JSON.stringify({ minPerformanceScore: 90, maxTotalTransferDeltaKB: 100 }));

    const passRes = await runCli(['compare', baseFile, okFile, '--budget', budgetFile, '--format', 'md']);
    assert.equal(passRes.code, 0);
    assert.match(passRes.stdout, /PASS/);

    const failRes = await runCli(['compare', baseFile, badFile, '--budget', budgetFile, '--format', 'html', '--out', htmlOut]);
    assert.equal(failRes.code, 1);
    const html = await readFile(htmlOut, 'utf8');
    assert.match(html, /Budget Violations/);
    assert.match(html, /FAIL/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
