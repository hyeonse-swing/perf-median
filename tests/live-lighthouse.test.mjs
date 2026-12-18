import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { aggregateRuns, computeStats, findChromeBinary, PACKAGE_VERSION, REPORT_SCHEMA_VERSION } from '../dist/esm/index.js';

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliBin = path.join(repoRoot, 'bin', 'perf-median.mjs');

async function runCli(args) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [cliBin, ...args], {
      cwd: repoRoot,
      timeout: 180_000,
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

test('Live Lighthouse E2E detects transfer regression (exit 1) and passes after recovery (exit 0)', async t => {
  const discovery = await findChromeBinary();
  if (!discovery.chromePath) {
    t.skip('No Chrome/Chromium binary available in this environment.');
    return;
  }

  const base = await mkdtemp(path.join(tmpdir(), 'perf-median-live-e2e-'));
  const fastDir = path.join(base, 'fast');
  const bloatedDir = path.join(base, 'bloated');
  await mkdir(fastDir, { recursive: true });
  await mkdir(bloatedDir, { recursive: true });

  await writeFile(
    path.join(fastDir, 'index.html'),
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fast Fixture</title></head><body><main><h1>Optimized Storefront</h1><p>Clean initial payload.</p></main><script src="/app.js"></script></body></html>`,
  );
  await writeFile(path.join(fastDir, 'app.js'), 'document.body.dataset.ready = "1";\n');

  // Deliberately bloated fixture (~320 KB script) to guarantee measurable transfer regression
  const bloatComment = 'x'.repeat(320 * 1024);
  await writeFile(
    path.join(bloatedDir, 'index.html'),
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bloated Fixture</title></head><body><main><h1>Bloated Storefront</h1><p>Unoptimized script payload.</p></main><script src="/app.js"></script></body></html>`,
  );
  await writeFile(path.join(bloatedDir, 'app.js'), `/* ${bloatComment} */\ndocument.body.dataset.ready = "1";\n`);

  const fastReportPath = path.join(base, 'fast.json');
  const bloatedReportPath = path.join(base, 'bloated.json');
  const budgetPath = path.join(base, 'budget.json');
  const htmlOut = path.join(base, 'diff.html');

  await writeFile(
    budgetPath,
    JSON.stringify({
      maxTotalTransferDeltaKB: 100,
      maxScriptTransferDeltaKB: 100,
    }),
  );

  try {
    const mFast = await runCli([
      'measure',
      '--serve',
      fastDir,
      '--runs',
      '2',
      '--preset',
      'desktop',
      '--out',
      fastReportPath,
    ]);
    assert.equal(mFast.code, 0, `fast measure failed: ${mFast.stderr}`);
    const fastReport = JSON.parse(await readFile(fastReportPath, 'utf8'));
    assert.equal(fastReport.schemaVersion, REPORT_SCHEMA_VERSION);
    assert.equal(fastReport.runs.length, 2);
    assert.ok(fastReport.summary.scores.performance.median >= 80);

    const mBloated = await runCli([
      'measure',
      '--serve',
      bloatedDir,
      '--runs',
      '2',
      '--preset',
      'desktop',
      '--out',
      bloatedReportPath,
    ]);
    assert.equal(mBloated.code, 0, `bloated measure failed: ${mBloated.stderr}`);
    const bloatedReport = JSON.parse(await readFile(bloatedReportPath, 'utf8'));
    assert.ok(
      bloatedReport.summary.transferBytes.script.median - fastReport.summary.transferBytes.script.median > 250_000,
      `Expected >250KB script delta, got fast=${fastReport.summary.transferBytes.script.median} bloated=${bloatedReport.summary.transferBytes.script.median}`,
    );

    // Regression must fail budget gate (exit 1) and produce standalone HTML report
    const failCmp = await runCli([
      'compare',
      fastReportPath,
      bloatedReportPath,
      '--budget',
      budgetPath,
      '--format',
      'html',
      '--out',
      htmlOut,
    ]);
    assert.equal(failCmp.code, 1, 'Expected regression comparison to exit 1');
    const html = await readFile(htmlOut, 'utf8');
    assert.match(html, /Budget Violations/);
    assert.match(html, /scriptTransferKB/);

    // Recovery comparison must pass (exit 0)
    const passCmp = await runCli([
      'compare',
      fastReportPath,
      fastReportPath,
      '--budget',
      budgetPath,
      '--format',
      'json',
    ]);
    assert.equal(passCmp.code, 0, `Expected clean comparison to exit 0: ${passCmp.stderr}`);
    const cmpJson = JSON.parse(passCmp.stdout);
    assert.equal(cmpJson.passed, true);
    assert.equal(cmpJson.environmentMatch, true);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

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

test('Live Lighthouse multi-run (--cmd + --runs 3 --warmup 1) computes accurate median/IQR and cleans up child server', async t => {
  const discovery = await findChromeBinary();
  if (!discovery.chromePath) {
    t.skip('No Chrome/Chromium binary available in this environment.');
    return;
  }

  const base = await mkdtemp(path.join(tmpdir(), 'perf-median-multirun-'));
  try {
    const port = await getFreePort();
    const serverScript = path.join(base, 'app-server.mjs');
    const outPath = path.join(base, 'multirun.json');
    await writeFile(
      serverScript,
      `import http from 'node:http';
const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Multi-run App</title></head><body><main><h1>Multi-run Fixture</h1><p>Stable response for median and IQR verification.</p></main></body></html>';
const s = http.createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
});
s.listen(${port}, '127.0.0.1');
`,
      'utf8',
    );

    const targetUrl = `http://127.0.0.1:${port}/`;
    const res = await runCli([
      'measure',
      '--url',
      targetUrl,
      '--cmd',
      `"${process.execPath}" "${serverScript}"`,
      '--runs',
      '3',
      '--warmup',
      '1',
      '--preset',
      'desktop',
      '--out',
      outPath,
    ]);
    assert.equal(res.code, 0, `multi-run measure failed: ${res.stderr}`);
    assert.match(res.stderr, /warmup 1\/1/);
    assert.match(res.stderr, /run 3\/3/);

    const report = JSON.parse(await readFile(outPath, 'utf8'));
    assert.equal(report.schemaVersion, REPORT_SCHEMA_VERSION);
    assert.equal(report.toolVersion, PACKAGE_VERSION);
    assert.equal(report.runsRequested, 3);
    assert.equal(report.warmupRuns, 1);
    assert.equal(report.runs.length, 3);
    assert.deepEqual(
      report.runs.map(r => r.index),
      [1, 2, 3],
    );

    // Verify summary median and IQR match direct computeStats & aggregateRuns over the 3 samples
    const expectedPerf = computeStats(report.runs.map(r => r.scores.performance), 1);
    const expectedLcp = computeStats(report.runs.map(r => r.vitals.lcpMs), 1);
    const expectedTransfer = computeStats(report.runs.map(r => r.transferBytes.total), 0);
    assert.deepEqual(report.summary.scores.performance, expectedPerf);
    assert.deepEqual(report.summary.vitals.lcpMs, expectedLcp);
    assert.deepEqual(report.summary.transferBytes.total, expectedTransfer);
    assert.deepEqual(report.summary, aggregateRuns(report.runs));

    // Verify --cmd server was cleanly terminated after measurement finished
    await assert.rejects(() => fetch(targetUrl), /fetch failed|ECONNREFUSED|socket/i);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
