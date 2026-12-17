import type { MetricStats, PerfRunSample, PerfSummary } from './types.js';

export function roundNumber(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) {
    throw new Error('Cannot compute quantile of an empty sample array.');
  }
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  const lower = sorted[base];
  const upper = sorted[Math.min(base + 1, sorted.length - 1)];
  return lower + rest * (upper - lower);
}

export function computeStats(values: readonly number[], decimals = 2): MetricStats {
  const finite = values.filter(v => typeof v === 'number' && Number.isFinite(v));
  if (finite.length === 0) {
    throw new Error('computeStats requires at least one finite numeric value.');
  }
  const sorted = [...finite].sort((a, b) => a - b);
  const median = roundNumber(quantile(sorted, 0.5), decimals);
  const p25 = roundNumber(quantile(sorted, 0.25), decimals);
  const p75 = roundNumber(quantile(sorted, 0.75), decimals);
  const min = roundNumber(sorted[0], decimals);
  const max = roundNumber(sorted[sorted.length - 1], decimals);
  const iqr = roundNumber(p75 - p25, decimals);
  return { count: sorted.length, median, min, max, p25, p75, iqr };
}

function computeOptionalStats(values: readonly (number | null)[], decimals = 2): MetricStats | null {
  const present = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (present.length === 0) return null;
  return computeStats(present, decimals);
}

export function aggregateRuns(runs: readonly PerfRunSample[]): PerfSummary {
  if (runs.length === 0) {
    throw new Error('Cannot aggregate an empty runs array.');
  }

  return {
    scores: {
      performance: computeStats(runs.map(r => r.scores.performance), 1),
      accessibility: computeOptionalStats(runs.map(r => r.scores.accessibility), 1),
      bestPractices: computeOptionalStats(runs.map(r => r.scores.bestPractices), 1),
      seo: computeOptionalStats(runs.map(r => r.scores.seo), 1),
    },
    vitals: {
      fcpMs: computeStats(runs.map(r => r.vitals.fcpMs), 1),
      lcpMs: computeStats(runs.map(r => r.vitals.lcpMs), 1),
      tbtMs: computeStats(runs.map(r => r.vitals.tbtMs), 1),
      cls: computeStats(runs.map(r => r.vitals.cls), 4),
      speedIndexMs: computeStats(runs.map(r => r.vitals.speedIndexMs), 1),
    },
    transferBytes: {
      total: computeStats(runs.map(r => r.transferBytes.total), 0),
      script: computeStats(runs.map(r => r.transferBytes.script), 0),
      stylesheet: computeStats(runs.map(r => r.transferBytes.stylesheet), 0),
      font: computeStats(runs.map(r => r.transferBytes.font), 0),
      image: computeStats(runs.map(r => r.transferBytes.image), 0),
      media: computeStats(runs.map(r => r.transferBytes.media), 0),
      document: computeStats(runs.map(r => r.transferBytes.document), 0),
      other: computeStats(runs.map(r => r.transferBytes.other), 0),
    },
  };
}
