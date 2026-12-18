import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { launch } from 'chrome-launcher';
import lighthouse from 'lighthouse';
import {
  aggregateRuns,
  compareMeasurements,
  computeEnvironmentFingerprint,
  findChromeBinary,
  renderHtmlReport,
  REPORT_SCHEMA_VERSION,
  startStaticServer,
} from '../dist/esm/index.js';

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

function buildRichComparison() {
  const baseline = makeReport([makeSample(1), makeSample(2), makeSample(3)]);
  // Mix improved, regressed, and unchanged metrics + env warning + budget violations
  const current = makeReport(
    [
      makeSample(1, {
        scores: { performance: 78, accessibility: 100, bestPractices: 96, seo: 100 },
        vitals: { fcpMs: 360, lcpMs: 2800, tbtMs: 12, cls: 0.14, speedIndexMs: 1950 },
        transferBytes: { total: 820_000, script: 420_000, stylesheet: 24_000, image: 120_000 },
      }),
      makeSample(2, {
        scores: { performance: 80, accessibility: 100, bestPractices: 96, seo: 100 },
        vitals: { fcpMs: 380, lcpMs: 2700, tbtMs: 12, cls: 0.12, speedIndexMs: 1900 },
        transferBytes: { total: 810_000, script: 410_000, stylesheet: 25_000, image: 120_000 },
      }),
    ],
    { cpuCount: 8 },
  );

  return compareMeasurements(baseline, current, {
    budget: {
      minPerformanceScore: 90,
      maxLcpMs: 2500,
      maxScriptTransferDeltaKB: 100,
    },
  });
}

test('renderHtmlReport emits semantic landmarks, accessible tables, and dual color-scheme styling', () => {
  const html = renderHtmlReport(buildRichComparison());

  assert.match(html, /<html lang="en">/);
  assert.match(html, /<meta name="color-scheme" content="light dark">/);
  assert.match(html, /<main class="main">/);
  assert.match(html, /<h1>@ihyeon\/perf-median Comparison Report<\/h1>/);
  assert.match(html, /<caption class="sr-only">Lighthouse median scores comparison<\/caption>/);
  assert.match(html, /<caption class="sr-only">Core Web Vitals median comparison<\/caption>/);
  assert.match(html, /<caption class="sr-only">Initial transfer size breakdown comparison<\/caption>/);
  assert.match(html, /<th scope="col">Metric<\/th>/);
  assert.match(html, /<th scope="row" class="cell-label">Performance<\/th>/);
  assert.match(html, /@media \(prefers-color-scheme: dark\)/);
});

test('renderHtmlReport achieves Lighthouse accessibility 100 (0 WCAG 2.0 A/AA violations) in light and dark modes', async t => {
  const discovery = await findChromeBinary();
  if (!discovery.chromePath) {
    t.skip('No Chrome/Chromium binary available in this environment.');
    return;
  }

  const dir = await mkdtemp(path.join(tmpdir(), 'perf-median-a11y-'));
  const failHtml = renderHtmlReport(buildRichComparison());
  const passComparison = compareMeasurements(
    makeReport([makeSample(1)]),
    makeReport([makeSample(1, { scores: { performance: 98 }, vitals: { lcpMs: 720 } })]),
    { budget: { minPerformanceScore: 90 } },
  );
  const passHtml = renderHtmlReport(passComparison);

  await writeFile(path.join(dir, 'fail.html'), failHtml, 'utf8');
  await writeFile(path.join(dir, 'pass.html'), passHtml, 'utf8');

  const server = await startStaticServer(dir);
  try {
    const schemes = [
      { name: 'light', blinkScheme: 1 },
      { name: 'dark', blinkScheme: 0 },
    ];

    for (const scheme of schemes) {
      const chrome = await launch({
        chromePath: discovery.chromePath,
        chromeFlags: [
          '--headless=new',
          '--no-sandbox',
          '--disable-gpu',
          '--disable-dev-shm-usage',
          `--blink-settings=preferredColorScheme=${scheme.blinkScheme}`,
        ],
        logLevel: 'error',
      });

      try {
        for (const page of ['fail.html', 'pass.html']) {
          const result = await lighthouse(
            `${server.origin}/${page}`,
            {
              port: chrome.port,
              logLevel: 'error',
              output: 'json',
            },
            {
              extends: 'lighthouse:default',
              settings: {
                formFactor: 'desktop',
                screenEmulation: {
                  mobile: false,
                  width: 1280,
                  height: 900,
                  deviceScaleFactor: 1,
                  disabled: false,
                },
                onlyCategories: ['accessibility'],
              },
            },
          );

          assert.ok(result?.lhr, `Expected Lighthouse LHR for ${page} (${scheme.name})`);
          const a11yScore = result.lhr.categories.accessibility?.score;
          const failingAudits = Object.values(result.lhr.audits)
            .filter(audit => audit.score !== null && audit.score < 1)
            .map(audit => `${audit.id}: ${audit.title}`);

          assert.equal(
            a11yScore,
            1,
            `Expected accessibility score 1.0 (100) for ${page} in ${scheme.name} mode, got ${a11yScore}. Failing audits: ${failingAudits.join('; ')}`,
          );
          assert.deepEqual(
            failingAudits,
            [],
            `Expected 0 failing accessibility audits for ${page} in ${scheme.name} mode`,
          );
        }
      } finally {
        await chrome.kill();
      }
    }
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
