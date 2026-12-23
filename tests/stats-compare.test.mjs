import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateRuns,
  compareEnvironments,
  compareMeasurements,
  computeEnvironmentFingerprint,
  computeStats,
  evaluateBudget,
  parseBudgetJson,
  parseReportJson,
  renderHtmlReport,
  renderMarkdownReport,
  REPORT_SCHEMA_VERSION,
} from '../dist/esm/core/index.js';
import { extractRunSampleFromLhr } from '../dist/esm/index.js';

function makeSample(index, overrides = {}) {
  return {
    index,
    fetchedAt: '2026-12-17T00:00:00.000Z',
    scores: { performance: 95, accessibility: 100, bestPractices: 100, seo: 100, ...(overrides.scores ?? {}) },
    vitals: { fcpMs: 420, lcpMs: 880, tbtMs: 12, cls: 0.002, speedIndexMs: 740, ...(overrides.vitals ?? {}) },
    transferBytes: {
      total: 500_000,
      script: 180_000,
      stylesheet: 40_000,
      font: 80_000,
      image: 150_000,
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
    measuredAt: '2026-12-17T00:00:00.000Z',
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

test('computeStats calculates median, quartiles, IQR, min, and max accurately', () => {
  const odd = computeStats([90, 50, 70, 80, 60]);
  assert.deepEqual(odd, { count: 5, median: 70, min: 50, max: 90, p25: 60, p75: 80, iqr: 20 });

  const even = computeStats([10, 40, 20, 30]);
  assert.equal(even.median, 25);
  assert.equal(even.min, 10);
  assert.equal(even.max, 40);
  assert.equal(even.iqr, 15);

  assert.throws(() => computeStats([]), /at least one finite/);
});

test('environment comparison flags preset, path, OS, CPU, browser, and Lighthouse differences', () => {
  const base = makeReport([makeSample(1)]);
  const same = makeReport([makeSample(1)]);
  assert.equal(compareEnvironments(base.environment, same.environment).match, true);

  const diff = makeReport([makeSample(1)], { preset: 'desktop', os: 'darwin', cpuCount: 8, path: '/pricing' });
  const check = compareEnvironments(base.environment, diff.environment);
  assert.equal(check.match, false);
  assert.equal(check.warnings.length, 4);
});

test('budget evaluation detects both absolute and regression delta violations', () => {
  const baseline = makeReport([makeSample(1), makeSample(2), makeSample(3)]);
  const regressed = makeReport([
    makeSample(1, {
      scores: { performance: 78 },
      vitals: { lcpMs: 2800 },
      transferBytes: { total: 1_500_000, script: 600_000 },
    }),
  ]);

  const violations = evaluateBudget(baseline, regressed, {
    minPerformanceScore: 90,
    maxPerformanceDrop: 5,
    maxLcpMs: 2500,
    maxLcpDeltaMs: 500,
    maxTotalTransferDeltaKB: 200,
    maxScriptTransferDeltaKB: 100,
  });

  const metrics = new Set(violations.map(v => `${v.metric}:${v.kind}`));
  assert.ok(metrics.has('performance:absolute'));
  assert.ok(metrics.has('performance:delta'));
  assert.ok(metrics.has('lcpMs:absolute'));
  assert.ok(metrics.has('lcpMs:delta'));
  assert.ok(metrics.has('totalTransferKB:delta'));
  assert.ok(metrics.has('scriptTransferKB:delta'));
});

test('Markdown and HTML reporters include metrics, transfer breakdown, and escape XSS safely', () => {
  const baseline = makeReport([makeSample(1), makeSample(2)], { path: '/<script>alert(1)</script>' });
  const current = makeReport([
    makeSample(1, { scores: { performance: 98 }, vitals: { lcpMs: 700 }, transferBytes: { total: 420_000 } }),
    makeSample(2, { scores: { performance: 99 }, vitals: { lcpMs: 720 }, transferBytes: { total: 410_000 } }),
  ], { path: '/<script>alert(1)</script>' });

  const cmp = compareMeasurements(baseline, current, { budget: { minPerformanceScore: 90 } });
  assert.equal(cmp.passed, true);
  assert.equal(cmp.scores[0].direction, 'improved');

  const md = renderMarkdownReport(cmp);
  assert.match(md, /## @ihyeon\/perf-median Comparison — PASS/);
  assert.match(md, /Initial Transfer Breakdown/);
  assert.match(md, /JavaScript/);

  const html = renderHtmlReport(cmp);
  assert.match(html, /<!doctype html>/);
  assert.match(html, /@ihyeon\/perf-median Comparison Report/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('parseReportJson and parseBudgetJson handle UTF-8 BOM and reject invalid schemas', () => {
  const report = makeReport([makeSample(1)]);
  const parsed = parseReportJson(`\uFEFF${JSON.stringify(report)}`);
  assert.equal(parsed.schemaVersion, REPORT_SCHEMA_VERSION);

  assert.throws(() => parseReportJson('{"schemaVersion":"wrong"}'), /Unsupported report schemaVersion/);
  assert.throws(() => parseBudgetJson('{"schemaVersion":"wrong"}'), /Unsupported budget schemaVersion/);
});

test('unknown budget keys cannot silently disable a threshold in JSON or direct API calls', () => {
  const report = makeReport([makeSample(1)]);
  const typo = { schemaVersion: 'perf-median/budget-1', maxLCPMs: 1 };
  const diagnostic = /Unknown budget key "maxLCPMs".*maxLcpMs/;
  assert.throws(() => parseBudgetJson(JSON.stringify(typo)), diagnostic);
  assert.throws(() => evaluateBudget(report, report, typo), diagnostic);
  assert.throws(() => compareMeasurements(report, report, {
    budget: { minPerformanceScore: 50, maxLCPMs: 1 },
  }), diagnostic);
  assert.throws(() => parseBudgetJson('{"unexpected":1}'), /Unknown budget key "unexpected"/);
  const valid = parseBudgetJson('{"schemaVersion":"perf-median/budget-1","maxLcpMs":1}');
  assert.equal(evaluateBudget(report, report, valid).length, 1);
  assert.deepEqual(parseBudgetJson('{"maxLcpMs":0}'), { maxLcpMs: 0 });
});

test('configured minimum for an unmeasured optional score fails the comparison', () => {
  const report = makeReport([makeSample(1, { scores: { accessibility: null, bestPractices: null } })]);
  const cmp = compareMeasurements(report, report, { budget: { minAccessibilityScore: 90, minBestPracticesScore: 90 } });
  assert.equal(cmp.passed, false);
  assert.deepEqual(cmp.budgetViolations.map(v => [v.metric, v.actual]), [
    ['accessibility', null],
    ['bestPractices', null],
  ]);
  assert.match(cmp.budgetViolations[0].message, /accessibility median was not measured/);
  assert.equal(compareMeasurements(report, report, { budget: { minPerformanceScore: 90 } }).passed, true);
});

test('reports with missing required medians or a zero LCP are rejected by CLI parsing and the comparison API', () => {
  const valid = makeReport([makeSample(1, { vitals: { tbtMs: 0, cls: 0 } })]);
  const unknownLcp = structuredClone(valid);
  delete unknownLcp.summary.vitals.lcpMs.median;
  const budget = { maxLcpMs: 1 };
  assert.throws(() => parseReportJson(JSON.stringify(unknownLcp)), /summary\.vitals\.lcpMs\.median/);
  assert.throws(() => compareMeasurements(valid, unknownLcp, { budget }), /summary\.vitals\.lcpMs\.median/);

  const priorZero = makeReport([makeSample(1, { vitals: { lcpMs: 0 } })]);
  assert.throws(() => parseReportJson(JSON.stringify(priorZero)), /lcpMs\.median must be a positive finite number/);
  assert.throws(() => evaluateBudget(valid, priorZero, budget), /lcpMs\.median must be a positive finite number/);
  assert.deepEqual(evaluateBudget(valid, valid, { maxTbtMs: 0, maxCls: 0 }), []);
});

test('extractRunSampleFromLhr extracts scores, vitals, and resource transfer breakdown', () => {
  const sample = extractRunSampleFromLhr(
    {
      fetchTime: '2026-12-17T01:00:00.000Z',
      categories: {
        performance: { score: 0.94 },
        accessibility: { score: 1 },
        'best-practices': { score: 0.96 },
        seo: { score: 1 },
      },
      audits: {
        'first-contentful-paint': { numericValue: 410.4 },
        'largest-contentful-paint': { numericValue: 912.6 },
        'total-blocking-time': { numericValue: 22.1 },
        'cumulative-layout-shift': { numericValue: 0.0042 },
        'speed-index': { numericValue: 780.9 },
        'resource-summary': {
          details: {
            items: [
              { resourceType: 'total', transferSize: 512000 },
              { resourceType: 'script', transferSize: 150000 },
              { resourceType: 'stylesheet', transferSize: 32000 },
              { resourceType: 'font', transferSize: 75000 },
              { resourceType: 'image', transferSize: 220000 },
              { resourceType: 'document', transferSize: 15000 },
              { resourceType: 'other', transferSize: 20000 },
            ],
          },
        },
      },
    },
    1,
  );
  assert.equal(sample.scores.performance, 94);
  assert.equal(sample.vitals.lcpMs, 912.6);
  assert.equal(sample.transferBytes.total, 512000);
  assert.equal(sample.transferBytes.font, 75000);
});

test('Lighthouse errors and missing measurements never become zero, while measured zeros are preserved', () => {
  const lhr = {
    categories: { performance: { score: 0.94 } },
    audits: {
      'first-contentful-paint': { numericValue: 410 },
      'largest-contentful-paint': { numericValue: 920 },
      'total-blocking-time': { numericValue: 0 },
      'cumulative-layout-shift': { numericValue: 0 },
      'speed-index': { numericValue: 720 },
      'network-requests': { details: { items: [] } },
    },
  };
  const measured = extractRunSampleFromLhr(lhr, 1);
  assert.equal(measured.vitals.tbtMs, 0);
  assert.equal(measured.vitals.cls, 0);
  assert.equal(measured.transferBytes.total, 0);
  assert.equal(measured.scores.accessibility, null);

  const missedPaint = structuredClone(lhr);
  missedPaint.audits['largest-contentful-paint'] = { scoreDisplayMode: 'error', errorMessage: 'NO_LCP' };
  assert.throws(() => extractRunSampleFromLhr(missedPaint, 1), /largest-contentful-paint.*NO_LCP/);
  missedPaint.audits['largest-contentful-paint'].numericValue = 0;
  assert.throws(() => extractRunSampleFromLhr(missedPaint, 1), /largest-contentful-paint.*NO_LCP/);

  delete lhr.audits['network-requests'];
  assert.throws(() => extractRunSampleFromLhr(lhr, 1), /did not measure transfer bytes/);
  delete lhr.audits['total-blocking-time'];
  assert.throws(() => extractRunSampleFromLhr(lhr, 1), /did not measure "total-blocking-time"/);
});
