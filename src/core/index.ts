export {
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
  type PerfRunSample,
  type PerfSummary,
  type Preset,
  type ScoreSample,
  type TransferBytes,
  type VitalsSample,
} from './types.js';
export { aggregateRuns, computeStats, roundNumber } from './stats.js';
export {
  compareEnvironments,
  compareMeasurements,
  computeEnvironmentFingerprint,
  evaluateBudget,
  parseBudgetJson,
  parseReportJson,
  type CompareOptions,
} from './compare.js';
export {
  formatMetricDelta,
  formatMetricValue,
  renderHtmlReport,
  renderMarkdownReport,
} from './report.js';
