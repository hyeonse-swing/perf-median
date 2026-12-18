import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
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
  startCommandServer,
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

async function getFreePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(err => (err ? reject(err) : resolve(port)));
    });
  });
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

test('startStaticServer serves static files on ephemeral port, blocks traversal, and closes cleanly', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'perf-median-srv-'));
  await writeFile(path.join(dir, 'index.html'), '<h1>Hello</h1>', 'utf8');
  await writeFile(path.join(dir, 'app.js'), 'console.log(1);', 'utf8');

  const srv = await startStaticServer(dir);
  let closed = false;
  try {
    assert.match(srv.origin, /^http:\/\/127\.0\.0\.1:\d+$/);

    const htmlRes = await fetch(`${srv.origin}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get('content-type') ?? '', /text\/html/);
    assert.equal(await htmlRes.text(), '<h1>Hello</h1>');

    const jsRes = await fetch(`${srv.origin}/app.js`);
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get('content-type') ?? '', /text\/javascript/);

    const missingRes = await fetch(`${srv.origin}/missing.txt`);
    assert.equal(missingRes.status, 404);

    // Close cleanly (must also close keep-alive sockets promptly and be idempotent)
    const closeStart = Date.now();
    await srv.close();
    await srv.close();
    closed = true;
    assert.ok(Date.now() - closeStart < 2_000, 'Expected static server to close promptly without hanging on keep-alive sockets');

    await assert.rejects(() => fetch(`${srv.origin}/`), /fetch failed|ECONNREFUSED|socket/i);
  } finally {
    if (!closed) await srv.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('startCommandServer detects readiness, terminates child tree cleanly, and fails fast on early exit or timeout', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'perf-median-cmd-srv-'));
  try {
    // 1. Normal lifecycle: spawn real HTTP server, verify readiness, and confirm process termination on close()
    const port = await getFreePort();
    const pidFile = path.join(dir, 'server.pid');
    const serverScript = path.join(dir, 'server.mjs');
    await writeFile(
      serverScript,
      `import { writeFileSync } from 'node:fs';
import http from 'node:http';
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid), 'utf8');
const s = http.createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><html lang="en"><head><title>OK</title></head><body><main><h1>Ready</h1></main></body></html>');
});
s.listen(${port}, '127.0.0.1');
`,
      'utf8',
    );

    const readyUrl = `http://127.0.0.1:${port}/`;
    const started = await startCommandServer(`"${process.execPath}" "${serverScript}"`, readyUrl, {
      cwd: dir,
      timeoutMs: 10_000,
    });
    try {
      assert.equal(started.origin, `http://127.0.0.1:${port}`);
      const res = await fetch(readyUrl);
      assert.equal(res.status, 200);
      assert.match(await res.text(), /Ready/);
    } finally {
      await started.close();
      await started.close();
    }

    const childPid = Number((await readFile(pidFile, 'utf8')).trim());
    assert.ok(Number.isInteger(childPid) && childPid > 0);
    await assert.rejects(() => fetch(readyUrl), /fetch failed|ECONNREFUSED|socket/i);
    // Give the OS a brief moment to reap the terminated child PID if needed
    for (let i = 0; i < 15 && isProcessAlive(childPid); i++) {
      await new Promise(r => setTimeout(r, 100));
    }
    assert.equal(isProcessAlive(childPid), false, `Expected server child PID ${childPid} to be terminated`);

    // 2. Early non-zero exit must fail fast with descriptive error (code + stderr)
    const crashScript = path.join(dir, 'crash.mjs');
    await writeFile(
      crashScript,
      `process.stderr.write('boom: failed to bind\\n');\nprocess.exit(42);\n`,
      'utf8',
    );
    const deadPort = await getFreePort();
    const crashStart = Date.now();
    await assert.rejects(
      () =>
        startCommandServer(`"${process.execPath}" "${crashScript}"`, `http://127.0.0.1:${deadPort}/`, {
          cwd: dir,
          timeoutMs: 15_000,
        }),
      err => {
        assert.match(err.message, /exited early with code 42/);
        assert.match(err.message, /boom: failed to bind/);
        return true;
      },
    );
    assert.ok(
      Date.now() - crashStart < 5_000,
      `Expected early non-zero exit to fail fast, took ${Date.now() - crashStart}ms`,
    );

    // 3. Readiness timeout must cleanly terminate the silent child process
    const silentPidFile = path.join(dir, 'silent.pid');
    const silentScript = path.join(dir, 'silent.mjs');
    await writeFile(
      silentScript,
      `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(silentPidFile)}, String(process.pid), 'utf8');
setInterval(() => {}, 10_000);
`,
      'utf8',
    );
    const silentPort = await getFreePort();
    await assert.rejects(
      () =>
        startCommandServer(`"${process.execPath}" "${silentScript}"`, `http://127.0.0.1:${silentPort}/`, {
          cwd: dir,
          timeoutMs: 800,
        }),
      /Timed out waiting for/,
    );
    const silentPid = Number((await readFile(silentPidFile, 'utf8')).trim());
    for (let i = 0; i < 15 && isProcessAlive(silentPid); i++) {
      await new Promise(r => setTimeout(r, 100));
    }
    assert.equal(isProcessAlive(silentPid), false, `Expected timed-out child PID ${silentPid} to be terminated`);
  } finally {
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
