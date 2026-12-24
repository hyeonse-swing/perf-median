import { comparisonPath, reportUrl } from './privacy.js';
import { createHash } from 'node:crypto';
import { roundNumber } from './stats.js';
import {
  BUDGET_SCHEMA_VERSION,
  COMPARISON_SCHEMA_VERSION,
  REPORT_SCHEMA_VERSION,
  type BudgetViolation,
  type EnvironmentInfo,
  type MetricComparison,
  type MetricStats,
  type PerfBudget,
  type PerfComparison,
  type PerfReport,
} from './types.js';

export function computeEnvironmentFingerprint(env: Omit<EnvironmentInfo, 'fingerprint'>): string {
  const canonical = JSON.stringify({
    os: env.os,
    arch: env.arch,
    cpuCount: env.cpuCount,
    browserVersion: env.browserVersion,
    lighthouseVersion: env.lighthouseVersion,
    preset: env.preset,
    path: env.path,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

export function compareEnvironments(
  baseline: EnvironmentInfo,
  current: EnvironmentInfo,
): { match: boolean; warnings: string[] } {
  const warnings: string[] = [];
  if (baseline.preset !== current.preset) {
    warnings.push(`Preset mismatch: baseline="${baseline.preset}" vs current="${current.preset}".`);
  }
  const baselinePath = comparisonPath(baseline.path);
  const currentPath = comparisonPath(current.path);
  if (baselinePath !== currentPath) {
    warnings.push(`Path mismatch: baseline="${baselinePath}" vs current="${currentPath}".`);
  }
  if (baseline.os !== current.os || baseline.arch !== current.arch) {
    warnings.push(
      `OS/Arch mismatch: baseline="${baseline.os}/${baseline.arch}" vs current="${current.os}/${current.arch}".`,
    );
  }
  if (baseline.cpuCount !== current.cpuCount) {
    warnings.push(`CPU core count mismatch: baseline=${baseline.cpuCount} vs current=${current.cpuCount}.`);
  }
  if (baseline.browserVersion !== current.browserVersion) {
    warnings.push(
      `Browser version mismatch: baseline="${baseline.browserVersion}" vs current="${current.browserVersion}".`,
    );
  }
  if (baseline.lighthouseVersion !== current.lighthouseVersion) {
    warnings.push(
      `Lighthouse version mismatch: baseline="${baseline.lighthouseVersion}" vs current="${current.lighthouseVersion}".`,
    );
  }
  return { match: warnings.length === 0, warnings };
}

function buildMetricComparison(
  metric: string,
  label: string,
  unit: MetricComparison['unit'],
  higherIsBetter: boolean,
  baseline: MetricStats,
  current: MetricStats,
): MetricComparison {
  const decimals = unit === 'cls' ? 4 : unit === 'bytes' ? 0 : 1;
  const delta = roundNumber(current.median - baseline.median, decimals);
  const deltaPercent =
    baseline.median === 0
      ? current.median === 0
        ? 0
        : null
      : roundNumber(((current.median - baseline.median) / baseline.median) * 100, 1);

  let direction: MetricComparison['direction'] = 'unchanged';
  if (delta !== 0) {
    const improved = higherIsBetter ? delta > 0 : delta < 0;
    direction = improved ? 'improved' : 'regressed';
  }

  return {
    metric,
    label,
    unit,
    higherIsBetter,
    baseline,
    current,
    delta,
    deltaPercent,
    direction,
  };
}

function bytesToKb(bytes: number): number {
  return roundNumber(bytes / 1024, 2);
}

export function evaluateBudget(
  baseline: PerfReport,
  current: PerfReport,
  budget: PerfBudget,
): BudgetViolation[] {
  assertBudget(budget);
  assertReportMeasurements(baseline);
  assertReportMeasurements(current);
  const violations: BudgetViolation[] = [];
  const cs = current.summary;
  const bs = baseline.summary;

  const checkMin = (
    metric: string,
    limit: number | undefined,
    actual: number | null | undefined,
    unit: string,
  ) => {
    if (limit === undefined) return;
    if (typeof actual !== 'number' || !Number.isFinite(actual)) {
      violations.push({
        metric,
        kind: 'absolute',
        limit,
        actual: null,
        unit,
        message: `${metric} median was not measured. Cannot check minimum ${limit}${unit}.`,
      });
      return;
    }
    if (actual < limit) {
      violations.push({
        metric,
        kind: 'absolute',
        limit,
        actual,
        unit,
        message: `${metric} median ${actual}${unit} is below minimum ${limit}${unit}.`,
      });
    }
  };

  const checkMax = (
    metric: string,
    limit: number | undefined,
    actual: number | null | undefined,
    unit: string,
  ) => {
    if (limit === undefined || actual === null || actual === undefined) return;
    if (actual > limit) {
      violations.push({
        metric,
        kind: 'absolute',
        limit,
        actual,
        unit,
        message: `${metric} median ${actual}${unit} exceeds budget ${limit}${unit}.`,
      });
    }
  };

  const checkMaxDelta = (
    metric: string,
    limit: number | undefined,
    delta: number,
    unit: string,
  ) => {
    if (limit === undefined) return;
    if (delta > limit) {
      violations.push({
        metric,
        kind: 'delta',
        limit,
        actual: delta,
        unit,
        message: `${metric} regressed by +${delta}${unit} (allowed +${limit}${unit}).`,
      });
    }
  };

  // Absolute thresholds
  checkMin('performance', budget.minPerformanceScore, cs.scores.performance.median, ' pts');
  checkMin('accessibility', budget.minAccessibilityScore, cs.scores.accessibility?.median, ' pts');
  checkMin('bestPractices', budget.minBestPracticesScore, cs.scores.bestPractices?.median, ' pts');
  checkMax('fcpMs', budget.maxFcpMs, cs.vitals.fcpMs.median, ' ms');
  checkMax('lcpMs', budget.maxLcpMs, cs.vitals.lcpMs.median, ' ms');
  checkMax('tbtMs', budget.maxTbtMs, cs.vitals.tbtMs.median, ' ms');
  checkMax('cls', budget.maxCls, cs.vitals.cls.median, '');
  checkMax('speedIndexMs', budget.maxSpeedIndexMs, cs.vitals.speedIndexMs.median, ' ms');
  checkMax('totalTransferKB', budget.maxTotalTransferKB, bytesToKb(cs.transferBytes.total.median), ' KB');
  checkMax('scriptTransferKB', budget.maxScriptTransferKB, bytesToKb(cs.transferBytes.script.median), ' KB');
  checkMax('stylesheetTransferKB', budget.maxStylesheetTransferKB, bytesToKb(cs.transferBytes.stylesheet.median), ' KB');
  checkMax('fontTransferKB', budget.maxFontTransferKB, bytesToKb(cs.transferBytes.font.median), ' KB');
  checkMax('imageTransferKB', budget.maxImageTransferKB, bytesToKb(cs.transferBytes.image.median), ' KB');
  checkMax('mediaTransferKB', budget.maxMediaTransferKB, bytesToKb(cs.transferBytes.media.median), ' KB');

  // Regression delta thresholds
  if (budget.maxPerformanceDrop !== undefined) {
    const drop = roundNumber(bs.scores.performance.median - cs.scores.performance.median, 1);
    if (drop > budget.maxPerformanceDrop) {
      violations.push({
        metric: 'performance',
        kind: 'delta',
        limit: budget.maxPerformanceDrop,
        actual: drop,
        unit: ' pts',
        message: `performance median dropped by -${drop} pts (allowed -${budget.maxPerformanceDrop} pts).`,
      });
    }
  }
  checkMaxDelta('fcpMs', budget.maxFcpDeltaMs, roundNumber(cs.vitals.fcpMs.median - bs.vitals.fcpMs.median, 1), ' ms');
  checkMaxDelta('lcpMs', budget.maxLcpDeltaMs, roundNumber(cs.vitals.lcpMs.median - bs.vitals.lcpMs.median, 1), ' ms');
  checkMaxDelta('tbtMs', budget.maxTbtDeltaMs, roundNumber(cs.vitals.tbtMs.median - bs.vitals.tbtMs.median, 1), ' ms');
  checkMaxDelta('cls', budget.maxClsDelta, roundNumber(cs.vitals.cls.median - bs.vitals.cls.median, 4), '');
  checkMaxDelta(
    'totalTransferKB',
    budget.maxTotalTransferDeltaKB,
    roundNumber((cs.transferBytes.total.median - bs.transferBytes.total.median) / 1024, 2),
    ' KB',
  );
  checkMaxDelta(
    'scriptTransferKB',
    budget.maxScriptTransferDeltaKB,
    roundNumber((cs.transferBytes.script.median - bs.transferBytes.script.median) / 1024, 2),
    ' KB',
  );
  checkMaxDelta(
    'imageTransferKB',
    budget.maxImageTransferDeltaKB,
    roundNumber((cs.transferBytes.image.median - bs.transferBytes.image.median) / 1024, 2),
    ' KB',
  );

  return violations;
}

export interface CompareOptions {
  budget?: PerfBudget;
  failOnEnvMismatch?: boolean;
}

export function compareMeasurements(
  baseline: PerfReport,
  current: PerfReport,
  options: CompareOptions = {},
): PerfComparison {
  assertReportMeasurements(baseline);
  assertReportMeasurements(current);
  const envCheck = compareEnvironments(baseline.environment, current.environment);
  const scores: MetricComparison[] = [
    buildMetricComparison(
      'performance',
      'Performance',
      'score',
      true,
      baseline.summary.scores.performance,
      current.summary.scores.performance,
    ),
  ];
  if (baseline.summary.scores.accessibility && current.summary.scores.accessibility) {
    scores.push(
      buildMetricComparison(
        'accessibility',
        'Accessibility',
        'score',
        true,
        baseline.summary.scores.accessibility,
        current.summary.scores.accessibility,
      ),
    );
  }
  if (baseline.summary.scores.bestPractices && current.summary.scores.bestPractices) {
    scores.push(
      buildMetricComparison(
        'bestPractices',
        'Best Practices',
        'score',
        true,
        baseline.summary.scores.bestPractices,
        current.summary.scores.bestPractices,
      ),
    );
  }
  if (baseline.summary.scores.seo && current.summary.scores.seo) {
    scores.push(
      buildMetricComparison(
        'seo',
        'SEO',
        'score',
        true,
        baseline.summary.scores.seo,
        current.summary.scores.seo,
      ),
    );
  }

  const vitals: MetricComparison[] = [
    buildMetricComparison('fcpMs', 'FCP', 'ms', false, baseline.summary.vitals.fcpMs, current.summary.vitals.fcpMs),
    buildMetricComparison('lcpMs', 'LCP', 'ms', false, baseline.summary.vitals.lcpMs, current.summary.vitals.lcpMs),
    buildMetricComparison('tbtMs', 'TBT', 'ms', false, baseline.summary.vitals.tbtMs, current.summary.vitals.tbtMs),
    buildMetricComparison('cls', 'CLS', 'cls', false, baseline.summary.vitals.cls, current.summary.vitals.cls),
    buildMetricComparison(
      'speedIndexMs',
      'Speed Index',
      'ms',
      false,
      baseline.summary.vitals.speedIndexMs,
      current.summary.vitals.speedIndexMs,
    ),
  ];

  const transfer: MetricComparison[] = [
    buildMetricComparison('total', 'Total Transfer', 'bytes', false, baseline.summary.transferBytes.total, current.summary.transferBytes.total),
    buildMetricComparison('script', 'JavaScript', 'bytes', false, baseline.summary.transferBytes.script, current.summary.transferBytes.script),
    buildMetricComparison('stylesheet', 'CSS', 'bytes', false, baseline.summary.transferBytes.stylesheet, current.summary.transferBytes.stylesheet),
    buildMetricComparison('font', 'Fonts', 'bytes', false, baseline.summary.transferBytes.font, current.summary.transferBytes.font),
    buildMetricComparison('image', 'Images', 'bytes', false, baseline.summary.transferBytes.image, current.summary.transferBytes.image),
    buildMetricComparison('media', 'Media', 'bytes', false, baseline.summary.transferBytes.media, current.summary.transferBytes.media),
    buildMetricComparison('document', 'Document', 'bytes', false, baseline.summary.transferBytes.document, current.summary.transferBytes.document),
    buildMetricComparison('other', 'Other', 'bytes', false, baseline.summary.transferBytes.other, current.summary.transferBytes.other),
  ];

  const budgetViolations = options.budget
    ? evaluateBudget(baseline, current, options.budget)
    : [];
  const failOnEnvMismatch = Boolean(options.failOnEnvMismatch);
  const passed = budgetViolations.length === 0 && (!failOnEnvMismatch || envCheck.match);

  return {
    schemaVersion: COMPARISON_SCHEMA_VERSION,
    comparedAt: new Date().toISOString(),
    passed,
    failOnEnvMismatch,
    environmentMatch: envCheck.match,
    environmentWarnings: envCheck.warnings,
    baseline: {
      measuredAt: baseline.measuredAt,
      url: reportUrl(baseline.url),
      path: comparisonPath(baseline.path),
      preset: baseline.preset,
      runs: baseline.runs.length,
      fingerprint: baseline.environment.fingerprint,
    },
    current: {
      measuredAt: current.measuredAt,
      url: reportUrl(current.url),
      path: comparisonPath(current.path),
      preset: current.preset,
      runs: current.runs.length,
      fingerprint: current.environment.fingerprint,
    },
    scores,
    vitals,
    transfer,
    budgetViolations,
  };
}

export function parseReportJson(raw: string): PerfReport {
  const cleaned = raw.replace(/^\uFEFF/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (error) {
    throw new Error(`Invalid perf-median report JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('perf-median report must be a JSON object.');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== REPORT_SCHEMA_VERSION) {
    throw new Error(`Unsupported report schemaVersion "${String(obj.schemaVersion)}". Expected "${REPORT_SCHEMA_VERSION}".`);
  }
  if (!obj.summary || !obj.environment || !Array.isArray(obj.runs) || obj.runs.length === 0) {
    throw new Error('perf-median report is missing summary, environment, or runs.');
  }
  assertReportMeasurements(obj);
  return parsed as PerfReport;
}

const REQUIRED_METRICS = {
  scores: ['performance'],
  vitals: ['fcpMs', 'lcpMs', 'tbtMs', 'cls', 'speedIndexMs'],
  transferBytes: ['total', 'script', 'stylesheet', 'font', 'image', 'media', 'document', 'other'],
} as const;

function readField(value: unknown, key: string): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return (value as Record<string, unknown>)[key];
  }
}

function assertReportMeasurements(report: { summary?: unknown; runs?: unknown }): void {
  for (const [group, metrics] of Object.entries(REQUIRED_METRICS)) {
    for (const metric of metrics) {
      const paint = metric === 'fcpMs' || metric === 'lcpMs';
      const summary = readField(readField(report.summary, group), metric);
      const check = (value: unknown, path: string) => {
        if (typeof value !== 'number' || !Number.isFinite(value) || (paint && value <= 0)) {
          throw new Error(`perf-median report ${path} must be a ${paint ? 'positive ' : ''}finite number.`);
        }
      };
      check(readField(summary, 'median'), `summary.${group}.${metric}.median`);
      if (Array.isArray(report.runs)) {
        for (const [i, run] of report.runs.entries()) {
          check(readField(readField(run, group), metric), `runs[${i}].${group}.${metric}`);
        }
      }
    }
  }
}

const NUMERIC_BUDGET_KEYS: readonly (keyof Omit<PerfBudget, 'schemaVersion'>)[] = [
  'minPerformanceScore',
  'minAccessibilityScore',
  'minBestPracticesScore',
  'maxFcpMs',
  'maxLcpMs',
  'maxTbtMs',
  'maxCls',
  'maxSpeedIndexMs',
  'maxTotalTransferKB',
  'maxScriptTransferKB',
  'maxStylesheetTransferKB',
  'maxFontTransferKB',
  'maxImageTransferKB',
  'maxMediaTransferKB',
  'maxPerformanceDrop',
  'maxFcpDeltaMs',
  'maxLcpDeltaMs',
  'maxTbtDeltaMs',
  'maxClsDelta',
  'maxTotalTransferDeltaKB',
  'maxScriptTransferDeltaKB',
  'maxImageTransferDeltaKB',
];

export function parseBudgetJson(raw: string): PerfBudget {
  const cleaned = raw.replace(/^\uFEFF/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (error) {
    throw new Error(`Invalid perf-median budget JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  assertBudget(parsed);
  return parsed;
}

function assertBudget(parsed: unknown): asserts parsed is PerfBudget {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('perf-median budget must be a JSON object.');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== undefined && obj.schemaVersion !== BUDGET_SCHEMA_VERSION) {
    throw new Error(`Unsupported budget schemaVersion "${String(obj.schemaVersion)}". Expected "${BUDGET_SCHEMA_VERSION}".`);
  }
  for (const key of Object.keys(obj)) {
    if (key === 'schemaVersion') continue;
    if (!NUMERIC_BUDGET_KEYS.some(name => name === key)) {
      const match = NUMERIC_BUDGET_KEYS.find(name => name.toLowerCase() === key.toLowerCase());
      const hint = match ? ` Did you mean "${match}"?` : '';
      throw new Error(`Unknown budget key ${JSON.stringify(key)}.${hint}`);
    }
    const val = obj[key];
    if (val !== undefined && (typeof val !== 'number' || !Number.isFinite(val))) {
      throw new Error(`Invalid budget threshold "${key}": expected a finite number.`);
    }
  }
}
