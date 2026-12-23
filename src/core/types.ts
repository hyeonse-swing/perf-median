export const REPORT_SCHEMA_VERSION = 'perf-median/report-1' as const;
export const BUDGET_SCHEMA_VERSION = 'perf-median/budget-1' as const;
export const COMPARISON_SCHEMA_VERSION = 'perf-median/comparison-1' as const;

export type Preset = 'mobile' | 'desktop';

export interface ScoreSample {
  performance: number;
  accessibility: number | null;
  bestPractices: number | null;
  seo: number | null;
}

export interface VitalsSample {
  fcpMs: number;
  lcpMs: number;
  tbtMs: number;
  cls: number;
  speedIndexMs: number;
}

export interface TransferBytes {
  total: number;
  script: number;
  stylesheet: number;
  font: number;
  image: number;
  media: number;
  document: number;
  other: number;
}

export interface PerfRunSample {
  index: number;
  fetchedAt: string;
  scores: ScoreSample;
  vitals: VitalsSample;
  transferBytes: TransferBytes;
}

export interface MetricStats {
  count: number;
  median: number;
  min: number;
  max: number;
  p25: number;
  p75: number;
  iqr: number;
}

export interface PerfSummary {
  scores: {
    performance: MetricStats;
    accessibility: MetricStats | null;
    bestPractices: MetricStats | null;
    seo: MetricStats | null;
  };
  vitals: {
    fcpMs: MetricStats;
    lcpMs: MetricStats;
    tbtMs: MetricStats;
    cls: MetricStats;
    speedIndexMs: MetricStats;
  };
  transferBytes: {
    total: MetricStats;
    script: MetricStats;
    stylesheet: MetricStats;
    font: MetricStats;
    image: MetricStats;
    media: MetricStats;
    document: MetricStats;
    other: MetricStats;
  };
}

export interface EnvironmentInfo {
  os: string;
  arch: string;
  nodeVersion: string;
  cpuCount: number;
  browserVersion: string;
  browserUserAgent: string;
  lighthouseVersion: string;
  preset: Preset;
  path: string;
  fingerprint: string;
}

export interface PerfReport {
  schemaVersion: typeof REPORT_SCHEMA_VERSION;
  toolVersion: string;
  measuredAt: string;
  url: string;
  path: string;
  preset: Preset;
  runsRequested: number;
  warmupRuns: number;
  environment: EnvironmentInfo;
  runs: PerfRunSample[];
  summary: PerfSummary;
}

export interface PerfBudget {
  schemaVersion?: typeof BUDGET_SCHEMA_VERSION;
  minPerformanceScore?: number;
  minAccessibilityScore?: number;
  minBestPracticesScore?: number;
  maxFcpMs?: number;
  maxLcpMs?: number;
  maxTbtMs?: number;
  maxCls?: number;
  maxSpeedIndexMs?: number;
  maxTotalTransferKB?: number;
  maxScriptTransferKB?: number;
  maxStylesheetTransferKB?: number;
  maxFontTransferKB?: number;
  maxImageTransferKB?: number;
  maxMediaTransferKB?: number;
  maxPerformanceDrop?: number;
  maxFcpDeltaMs?: number;
  maxLcpDeltaMs?: number;
  maxTbtDeltaMs?: number;
  maxClsDelta?: number;
  maxTotalTransferDeltaKB?: number;
  maxScriptTransferDeltaKB?: number;
  maxImageTransferDeltaKB?: number;
}

export interface BudgetViolation {
  metric: string;
  kind: 'absolute' | 'delta';
  limit: number;
  /** Null when the budget requires a measurement that the report lacks. */
  actual: number | null;
  unit: string;
  message: string;
}

export interface MetricComparison {
  metric: string;
  label: string;
  unit: 'score' | 'ms' | 'cls' | 'bytes';
  higherIsBetter: boolean;
  baseline: MetricStats;
  current: MetricStats;
  delta: number;
  deltaPercent: number | null;
  direction: 'improved' | 'regressed' | 'unchanged';
}

export interface PerfComparison {
  schemaVersion: typeof COMPARISON_SCHEMA_VERSION;
  comparedAt: string;
  passed: boolean;
  failOnEnvMismatch: boolean;
  environmentMatch: boolean;
  environmentWarnings: string[];
  baseline: {
    measuredAt: string;
    url: string;
    path: string;
    preset: Preset;
    runs: number;
    fingerprint: string;
  };
  current: {
    measuredAt: string;
    url: string;
    path: string;
    preset: Preset;
    runs: number;
    fingerprint: string;
  };
  scores: MetricComparison[];
  vitals: MetricComparison[];
  transfer: MetricComparison[];
  budgetViolations: BudgetViolation[];
}
