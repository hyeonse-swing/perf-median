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
  COMPARISON_SCHEMA_VERSION,
  computeEnvironmentFingerprint,
  computeStats,
  parseBudgetJson,
  REPORT_SCHEMA_VERSION,
} from '@ihyeon/perf-median/core';
import { PACKAGE_VERSION } from '@ihyeon/perf-median';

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

function makeSample(index, overrides = {}) {
  return {
    index,
    fetchedAt: '2026-12-18T00:00:00.000Z',
    scores: {
      performance: 95,
      accessibility: 100,
      bestPractices: 100,
      seo: 100,
      ...(overrides.scores ?? {}),
    },
    vitals: {
      fcpMs: 420,
      lcpMs: 880,
      tbtMs: 12,
      cls: 0.002,
      speedIndexMs: 740,
      ...(overrides.vitals ?? {}),
    },
    transferBytes: {
      total: 400_000,
      script: 140_000,
      stylesheet: 30_000,
      font: 60_000,
      image: 120_000,
      media: 0,
      document: 20_000,
      other: 30_000,
      ...(overrides.transferBytes ?? {}),
    },
  };
}

function makeReport(runs, envOverrides = {}) {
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
    ...envOverrides,
  };
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    toolVersion: '0.1.2',
    measuredAt: '2026-12-18T00:00:00.000Z',
    url: `http://127.0.0.1:4173${baseEnv.path}`,
    path: baseEnv.path,
    preset: baseEnv.preset,
    runsRequested: runs.length,
    warmupRuns: 0,
    environment: {
      ...baseEnv,
      fingerprint: computeEnvironmentFingerprint(baseEnv),
    },
    runs,
    summary: aggregateRuns(runs),
  };
}

test('core computeStats handles odd, even, single-sample, heavy-outlier, and non-finite arrays', () => {
  // Single-sample array: median == min == max == p25 == p75, IQR == 0
  assert.deepEqual(computeStats([1234.567]), {
    count: 1,
    median: 1234.57,
    min: 1234.57,
    max: 1234.57,
    p25: 1234.57,
    p75: 1234.57,
    iqr: 0,
  });

  // Odd-length unsorted array (must not mutate caller input)
  const oddInput = [300, 100, 500, 200, 400];
  const odd = computeStats(oddInput);
  assert.deepEqual(oddInput, [300, 100, 500, 200, 400]);
  assert.deepEqual(odd, {
    count: 5,
    median: 300,
    min: 100,
    max: 500,
    p25: 200,
    p75: 400,
    iqr: 200,
  });

  // Even-length arrays (2 elements and 6 elements)
  assert.deepEqual(computeStats([200, 100]), {
    count: 2,
    median: 150,
    min: 100,
    max: 200,
    p25: 125,
    p75: 175,
    iqr: 50,
  });
  assert.deepEqual(computeStats([600, 100, 500, 200, 400, 300]), {
    count: 6,
    median: 350,
    min: 100,
    max: 600,
    p25: 225,
    p75: 475,
    iqr: 250,
  });

  // Heavy single-sided outlier: median and IQR remain stable despite extreme max
  const heavyOutlier = computeStats([480, 510, 495, 505, 500, 490, 999_999]);
  assert.deepEqual(heavyOutlier, {
    count: 7,
    median: 500,
    min: 480,
    max: 999_999,
    p25: 492.5,
    p75: 507.5,
    iqr: 15,
  });

  // Heavy bilateral outliers (even-length): median and IQR ignore both extreme tails
  const bilateralOutliers = computeStats([1_000_000, 506, 500, 1, 510, 504, 502, 508]);
  assert.deepEqual(bilateralOutliers, {
    count: 8,
    median: 505,
    min: 1,
    max: 1_000_000,
    p25: 501.5,
    p75: 508.5,
    iqr: 7,
  });

  // Ignores non-finite entries and rejects arrays with no finite values
  assert.deepEqual(
    computeStats([30, Number.NaN, 10, Number.POSITIVE_INFINITY, 20, Number.NEGATIVE_INFINITY]),
    {
      count: 3,
      median: 20,
      min: 10,
      max: 30,
      p25: 15,
      p75: 25,
      iqr: 10,
    },
  );
  assert.throws(() => computeStats([Number.NaN, Number.POSITIVE_INFINITY]), /at least one finite/);

  // aggregateRuns handles single-sample runs with optional null category scores
  const summary = aggregateRuns([
    makeSample(1, { scores: { performance: 91, accessibility: null, bestPractices: null, seo: null } }),
  ]);
  assert.equal(summary.scores.performance.median, 91);
  assert.equal(summary.scores.performance.iqr, 0);
  assert.equal(summary.scores.accessibility, null);
  assert.equal(summary.scores.bestPractices, null);
  assert.equal(summary.scores.seo, null);
  assert.throws(() => aggregateRuns([]), /empty runs array/);
});

test('failing budget evaluation returns structured JSON/MD failure output and exit code 1 without crashing', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'perf-median-budget-fail-'));
  try {
    const baseFile = path.join(dir, 'baseline.json');
    const curFile = path.join(dir, 'current.json');
    const envMismatchFile = path.join(dir, 'env-mismatch.json');
    const budgetFile = path.join(dir, 'budget.json');

    await writeFile(baseFile, JSON.stringify(makeReport([makeSample(1), makeSample(2), makeSample(3)])));
    await writeFile(
      curFile,
      JSON.stringify(
        makeReport([
          makeSample(1, {
            scores: { performance: 74 },
            vitals: { lcpMs: 3100, cls: 0.25 },
            transferBytes: { total: 1_200_000, script: 520_000 },
          }),
        ]),
      ),
    );
    await writeFile(
      envMismatchFile,
      JSON.stringify(makeReport([makeSample(1)], { preset: 'desktop', cpuCount: 8 })),
    );
    await writeFile(
      budgetFile,
      JSON.stringify({
        minPerformanceScore: 90,
        maxPerformanceDrop: 5,
        maxLcpMs: 2500,
        maxCls: 0.1,
        maxScriptTransferDeltaKB: 100,
      }),
    );

    const jsonRes = await runCli(['compare', baseFile, curFile, '--budget', budgetFile, '--format', 'json']);
    assert.equal(jsonRes.code, 1);
    assert.equal(jsonRes.stderr, '');

    const parsed = JSON.parse(jsonRes.stdout);
    assert.equal(parsed.schemaVersion, COMPARISON_SCHEMA_VERSION);
    assert.equal(parsed.passed, false);
    assert.equal(parsed.environmentMatch, true);
    assert.ok(Array.isArray(parsed.budgetViolations) && parsed.budgetViolations.length >= 5);
    for (const v of parsed.budgetViolations) {
      assert.equal(typeof v.metric, 'string');
      assert.ok(v.kind === 'absolute' || v.kind === 'delta');
      assert.equal(typeof v.limit, 'number');
      assert.equal(typeof v.actual, 'number');
      assert.equal(typeof v.message, 'string');
    }

    const mdRes = await runCli(['compare', baseFile, curFile, '--budget', budgetFile, '--format', 'md']);
    assert.equal(mdRes.code, 1);
    assert.match(mdRes.stdout, /Comparison — FAIL/);
    assert.match(mdRes.stdout, /### Budget Violations/);
    assert.match(mdRes.stdout, /\*\*lcpMs\*\*/);

    const envRes = await runCli([
      'compare',
      baseFile,
      envMismatchFile,
      '--format',
      'json',
      '--fail-on-env-mismatch',
    ]);
    assert.equal(envRes.code, 1);
    const envParsed = JSON.parse(envRes.stdout);
    assert.equal(envParsed.passed, false);
    assert.equal(envParsed.failOnEnvMismatch, true);
    assert.equal(envParsed.environmentMatch, false);
    assert.ok(envParsed.environmentWarnings.length >= 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('malformed budget JSON and invalid CLI arguments return clear diagnostics and non-zero exit codes', async () => {
  // Direct core validation edge cases for parseBudgetJson
  assert.throws(() => parseBudgetJson('{not valid json'), /Invalid perf-median budget JSON/);
  assert.throws(() => parseBudgetJson('[1, 2, 3]'), /must be a JSON object/);
  assert.throws(() => parseBudgetJson('null'), /must be a JSON object/);
  assert.throws(() => parseBudgetJson('{"schemaVersion":"bad/1"}'), /Unsupported budget schemaVersion/);
  assert.throws(() => parseBudgetJson('{"maxLcpMs":"2000ms"}'), /Invalid budget threshold "maxLcpMs"/);

  const dir = await mkdtemp(path.join(tmpdir(), 'perf-median-bad-inputs-'));
  try {
    const validReport = path.join(dir, 'report.json');
    const brokenBudget = path.join(dir, 'broken-budget.json');
    const arrayBudget = path.join(dir, 'array-budget.json');
    const badTypeBudget = path.join(dir, 'bad-type-budget.json');
    const brokenReport = path.join(dir, 'broken-report.json');

    await writeFile(validReport, JSON.stringify(makeReport([makeSample(1)])));
    await writeFile(brokenBudget, '{ "minPerformanceScore": ');
    await writeFile(arrayBudget, '[]');
    await writeFile(badTypeBudget, JSON.stringify({ maxLcpMs: 'fast' }));
    await writeFile(brokenReport, '{"schemaVersion":"perf-median/report-1"}');

    // Malformed budget JSON -> exit 1 with diagnostic on stderr
    const synErr = await runCli(['compare', validReport, validReport, '--budget', brokenBudget, '--format', 'json']);
    assert.equal(synErr.code, 1);
    assert.equal(synErr.stdout, '');
    assert.match(synErr.stderr, /Comparison failed: Invalid perf-median budget JSON/);

    const arrErr = await runCli(['compare', validReport, validReport, '--budget', arrayBudget]);
    assert.equal(arrErr.code, 1);
    assert.match(arrErr.stderr, /Comparison failed: perf-median budget must be a JSON object/);

    const typeErr = await runCli(['compare', validReport, validReport, '--budget', badTypeBudget]);
    assert.equal(typeErr.code, 1);
    assert.match(typeErr.stderr, /Comparison failed: Invalid budget threshold "maxLcpMs"/);

    await writeFile(badTypeBudget, JSON.stringify({ minPerformanceScore: 50, maxLCPMs: 1 }));
    const typo = await runCli(['compare', validReport, validReport, '--budget', badTypeBudget, '--format', 'json']);
    assert.equal(typo.code, 1);
    assert.equal(typo.stdout, '');
    assert.match(typo.stderr, /Unknown budget key "maxLCPMs".*maxLcpMs/);

    const missingBudgetErr = await runCli([
      'compare',
      validReport,
      validReport,
      '--budget',
      path.join(dir, 'does-not-exist.json'),
    ]);
    assert.equal(missingBudgetErr.code, 1);
    assert.match(missingBudgetErr.stderr, /Comparison failed:/);

    const badReportErr = await runCli(['compare', brokenReport, validReport]);
    assert.equal(badReportErr.code, 1);
    assert.match(badReportErr.stderr, /Comparison failed: perf-median report is missing summary, environment, or runs/);

    // Invalid CLI argument cases -> exit 2 with clear diagnostic on stderr
    const argCases = [
      { args: ['bogus-cmd'], pattern: /Unknown command "bogus-cmd"/ },
      { args: ['measure'], pattern: /measure requires either --url <url> or --serve <dir>/ },
      { args: ['measure', '--url'], pattern: /Missing value for --url/ },
      { args: ['measure', '--url', 'http://127.0.0.1:4173', '--preset', 'tablet'], pattern: /Invalid --preset "tablet"/ },
      { args: ['measure', '--url', 'http://127.0.0.1:4173', '--runs', 'abc'], pattern: /Invalid integer for --runs: abc/ },
      { args: ['measure', '--url', 'http://127.0.0.1:4173', '--warmup', '1.5'], pattern: /Invalid integer for --warmup: 1\.5/ },
      { args: ['measure', '--url', 'http://127.0.0.1:4173', '--runs'], pattern: /Missing value for --runs/ },
      { args: ['compare', validReport], pattern: /Usage: perf-median compare/ },
      { args: ['compare', validReport, validReport, '--budget'], pattern: /Missing value for --budget/ },
      { args: ['compare', validReport, validReport, '--format', 'xml'], pattern: /Invalid --format "xml"/ },
      { args: ['doctor', '--chrome-path'], pattern: /Missing value for --chrome-path/ },
    ];

    for (const tc of argCases) {
      const res = await runCli(tc.args);
      assert.equal(res.code, 2, `Expected exit 2 for [${tc.args.join(' ')}], got ${res.code} (stderr: ${res.stderr})`);
      assert.match(res.stderr, tc.pattern);
    }

    // Out-of-range integer for --runs -> caught gracefully with exit 1
    const zeroRuns = await runCli(['measure', '--url', 'http://127.0.0.1:4173', '--runs', '0']);
    assert.equal(zeroRuns.code, 1);
    assert.match(zeroRuns.stderr, /Measurement failed: runs must be an integer between 1 and 25/);

    // Nonexistent explicit --chrome-path in doctor -> exit 1 with diagnostic
    const badChrome = await runCli(['doctor', '--chrome-path', path.join(dir, 'no-such-chrome')]);
    assert.equal(badChrome.code, 1);
    assert.match(badChrome.stderr, /Explicit --chrome-path does not exist/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('perf-median --version matches the manifest and doctor --json emits valid JSON schema', async () => {
  const manifest = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(PACKAGE_VERSION, manifest.version);

  const vLong = await runCli(['--version']);
  assert.equal(vLong.code, 0);
  assert.equal(vLong.stdout.trim(), manifest.version);
  assert.equal(vLong.stderr, '');

  const vShort = await runCli(['-v']);
  assert.equal(vShort.code, 0);
  assert.equal(vShort.stdout.trim(), manifest.version);

  const doc = await runCli(['doctor', '--json']);
  const report = JSON.parse(doc.stdout);
  assert.equal(report.package, '@ihyeon/perf-median');
  assert.equal(report.version, manifest.version);
  assert.equal(typeof report.node, 'string');
  assert.match(report.node, /^v\d+\.\d+\.\d+/);
  assert.equal(report.platform, `${process.platform}-${process.arch}`);
  assert.equal(typeof report.chromeFound, 'boolean');
  assert.ok(
    ['explicit', 'env', 'chrome-launcher', 'playwright-cache', 'missing'].includes(report.chromeSource),
    `Unexpected chromeSource: ${String(report.chromeSource)}`,
  );
  if (report.chromeFound) {
    assert.equal(doc.code, 0);
    assert.equal(typeof report.chromePath, 'string');
    assert.ok(report.chromePath.length > 0);
  } else {
    assert.equal(doc.code, 1);
    assert.equal(report.chromePath, null);
    assert.equal(report.chromeSource, 'missing');
  }
});
