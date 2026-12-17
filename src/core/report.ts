import type { MetricComparison, PerfComparison } from './types.js';

function formatBytes(bytes: number): string {
  const abs = Math.abs(bytes);
  const sign = bytes < 0 ? '-' : '';
  if (abs >= 1024 * 1024) return `${sign}${(abs / (1024 * 1024)).toFixed(2)} MB`;
  if (abs >= 1024) return `${sign}${(abs / 1024).toFixed(1)} KB`;
  return `${sign}${Math.round(abs)} B`;
}

export function formatMetricValue(value: number, unit: MetricComparison['unit']): string {
  switch (unit) {
    case 'score':
      return `${value.toFixed(1).replace(/\.0$/, '')}`;
    case 'ms':
      return `${Math.round(value)} ms`;
    case 'cls':
      return value.toFixed(3);
    case 'bytes':
      return formatBytes(value);
  }
}

export function formatMetricDelta(item: MetricComparison): string {
  if (item.delta === 0) return '0';
  const sign = item.delta > 0 ? '+' : '';
  const raw =
    item.unit === 'bytes'
      ? `${item.delta > 0 ? '+' : ''}${formatBytes(item.delta)}`
      : `${sign}${formatMetricValue(item.delta, item.unit)}`;
  const pct = item.deltaPercent === null ? '' : ` (${item.deltaPercent > 0 ? '+' : ''}${item.deltaPercent}%)`;
  return `${raw}${pct}`;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function mdTable(title: string, items: readonly MetricComparison[]): string[] {
  const lines = [
    `### ${title}`,
    '',
    '| Metric | Baseline (median ± IQR) | Current (median ± IQR) | Delta | Status |',
    '| --- | ---: | ---: | ---: | :---: |',
  ];
  for (const item of items) {
    const baseText = `${formatMetricValue(item.baseline.median, item.unit)} (±${formatMetricValue(item.baseline.iqr, item.unit)})`;
    const curText = `${formatMetricValue(item.current.median, item.unit)} (±${formatMetricValue(item.current.iqr, item.unit)})`;
    const status =
      item.direction === 'improved' ? 'Improved' : item.direction === 'regressed' ? 'Regressed' : 'Unchanged';
    lines.push(`| ${item.label} | ${baseText} | ${curText} | ${formatMetricDelta(item)} | ${status} |`);
  }
  lines.push('');
  return lines;
}

export function renderMarkdownReport(comparison: PerfComparison): string {
  const badge = comparison.passed ? 'PASS' : 'FAIL';
  const lines: string[] = [
    `## @ihyeon/perf-median Comparison — ${badge}`,
    '',
    `- **Baseline:** \`${comparison.baseline.path}\` (${comparison.baseline.preset}, ${comparison.baseline.runs} runs, \`${comparison.baseline.fingerprint.slice(0, 12)}\`)`,
    `- **Current:** \`${comparison.current.path}\` (${comparison.current.preset}, ${comparison.current.runs} runs, \`${comparison.current.fingerprint.slice(0, 12)}\`)`,
    `- **Environment match:** ${comparison.environmentMatch ? 'Yes' : 'No (see warnings)'}`,
    '',
  ];

  if (comparison.environmentWarnings.length > 0) {
    lines.push('### Environment Warnings', '');
    for (const warning of comparison.environmentWarnings) {
      lines.push(`- ${warning}`);
    }
    lines.push('');
  }

  if (comparison.budgetViolations.length > 0) {
    lines.push('### Budget Violations', '');
    for (const v of comparison.budgetViolations) {
      lines.push(`- **${v.metric}** (${v.kind}): ${v.message}`);
    }
    lines.push('');
  }

  lines.push(...mdTable('Lighthouse Scores', comparison.scores));
  lines.push(...mdTable('Core Web Vitals', comparison.vitals));
  lines.push(...mdTable('Initial Transfer Breakdown', comparison.transfer));

  return `${lines.join('\n')}\n`;
}

function htmlMetricRows(items: readonly MetricComparison[]): string {
  const maxVal = Math.max(
    1,
    ...items.flatMap(i => [i.baseline.median, i.current.median]),
  );

  return items
    .map(item => {
      const basePct = item.unit === 'score' ? Math.min(100, item.baseline.median) : Math.min(100, (item.baseline.median / maxVal) * 100);
      const curPct = item.unit === 'score' ? Math.min(100, item.current.median) : Math.min(100, (item.current.median / maxVal) * 100);
      const toneClass =
        item.direction === 'improved'
          ? 'pill--pass'
          : item.direction === 'regressed'
            ? 'pill--fail'
            : 'pill--neutral';
      return `<tr>
  <td class="cell-label">${escapeHtml(item.label)}</td>
  <td class="cell-num">${escapeHtml(formatMetricValue(item.baseline.median, item.unit))}<span class="cell-sub">IQR ${escapeHtml(formatMetricValue(item.baseline.iqr, item.unit))}</span></td>
  <td class="cell-num">${escapeHtml(formatMetricValue(item.current.median, item.unit))}<span class="cell-sub">IQR ${escapeHtml(formatMetricValue(item.current.iqr, item.unit))}</span></td>
  <td class="cell-bars" aria-hidden="true">
    <div class="bar-track"><div class="bar bar--base" style="width:${basePct.toFixed(1)}%"></div></div>
    <div class="bar-track"><div class="bar bar--cur bar--${item.direction}" style="width:${curPct.toFixed(1)}%"></div></div>
  </td>
  <td class="cell-num"><span class="pill ${toneClass}">${escapeHtml(formatMetricDelta(item))}</span></td>
</tr>`;
    })
    .join('\n');
}

export function renderHtmlReport(comparison: PerfComparison): string {
  const statusText = comparison.passed ? 'PASS' : 'FAIL';
  const statusClass = comparison.passed ? 'badge--pass' : 'badge--fail';

  const envBlock = comparison.environmentWarnings.length
    ? `<section class="panel panel--warn">
<h2>Environment Warnings</h2>
<ul>${comparison.environmentWarnings.map(w => `<li>${escapeHtml(w)}</li>`).join('')}</ul>
</section>`
    : '';

  const violationsBlock = comparison.budgetViolations.length
    ? `<section class="panel panel--fail">
<h2>Budget Violations (${comparison.budgetViolations.length})</h2>
<ul>${comparison.budgetViolations.map(v => `<li><strong>${escapeHtml(v.metric)}</strong> (${escapeHtml(v.kind)}): ${escapeHtml(v.message)}</li>`).join('')}</ul>
</section>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>@ihyeon/perf-median Report — ${statusText}</title>
<style>
  :root {
    --hds-paper: #faf9f6;
    --hds-surface: #ffffff;
    --hds-ink: #161614;
    --hds-muted: #5a5a55;
    --hds-line: #e4e2dc;
    --hds-accent: #1d4ed8;
    --hds-pass: #15803d;
    --hds-pass-bg: #dcfce7;
    --hds-fail: #b91c1c;
    --hds-fail-bg: #fee2e2;
    --hds-warn: #92400e;
    --hds-warn-bg: #fef3c7;
    --hds-radius: 10px;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --hds-paper: #111110;
      --hds-surface: #1b1b19;
      --hds-ink: #f3f2ee;
      --hds-muted: #a1a19a;
      --hds-line: #2d2d29;
      --hds-accent: #60a5fa;
      --hds-pass: #4ade80;
      --hds-pass-bg: #14532d;
      --hds-fail: #f87171;
      --hds-fail-bg: #7f1d1d;
      --hds-warn: #fbbf24;
      --hds-warn-bg: #78350f;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 32px 20px 64px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--hds-paper);
    color: var(--hds-ink);
    line-height: 1.5;
  }
  .wrap { max-width: 980px; margin: 0 auto; display: grid; gap: 20px; }
  header {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    padding: 20px 24px;
    background: var(--hds-surface);
    border: 1px solid var(--hds-line);
    border-radius: var(--hds-radius);
  }
  h1 { margin: 0; font-size: 1.25rem; }
  h2 { margin: 0 0 12px; font-size: 1rem; }
  .meta { color: var(--hds-muted); font-size: 0.875rem; margin: 4px 0 0; font-variant-numeric: tabular-nums; }
  .badge {
    padding: 6px 14px;
    border-radius: 999px;
    font-weight: 700;
    font-size: 0.875rem;
    letter-spacing: 0.04em;
  }
  .badge--pass { background: var(--hds-pass-bg); color: var(--hds-pass); }
  .badge--fail { background: var(--hds-fail-bg); color: var(--hds-fail); }
  .panel {
    background: var(--hds-surface);
    border: 1px solid var(--hds-line);
    border-radius: var(--hds-radius);
    padding: 20px 24px;
  }
  .panel--warn { border-color: var(--hds-warn); }
  .panel--fail { border-color: var(--hds-fail); }
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  th, td { padding: 10px 8px; border-bottom: 1px solid var(--hds-line); text-align: left; font-size: 0.9rem; }
  th { color: var(--hds-muted); font-weight: 600; font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.03em; }
  .cell-num { text-align: right; white-space: nowrap; }
  .cell-sub { display: block; color: var(--hds-muted); font-size: 0.75rem; }
  .cell-bars { width: 180px; }
  .bar-track { height: 7px; background: var(--hds-line); border-radius: 99px; overflow: hidden; margin: 3px 0; }
  .bar { height: 100%; border-radius: 99px; }
  .bar--base { background: var(--hds-muted); opacity: 0.55; }
  .bar--cur.bar--improved { background: var(--hds-pass); }
  .bar--cur.bar--regressed { background: var(--hds-fail); }
  .bar--cur.bar--unchanged { background: var(--hds-accent); }
  .pill { display: inline-block; padding: 2px 8px; border-radius: 6px; font-weight: 600; font-size: 0.82rem; }
  .pill--pass { background: var(--hds-pass-bg); color: var(--hds-pass); }
  .pill--fail { background: var(--hds-fail-bg); color: var(--hds-fail); }
  .pill--neutral { background: var(--hds-line); color: var(--hds-ink); }
  footer { color: var(--hds-muted); font-size: 0.8rem; text-align: center; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>@ihyeon/perf-median Comparison Report</h1>
      <p class="meta">Baseline: ${escapeHtml(comparison.baseline.path)} (${escapeHtml(comparison.baseline.preset)}, ${comparison.baseline.runs} runs) · Current: ${escapeHtml(comparison.current.path)} (${escapeHtml(comparison.current.preset)}, ${comparison.current.runs} runs)</p>
    </div>
    <span class="badge ${statusClass}">${statusText}</span>
  </header>
  ${envBlock}
  ${violationsBlock}
  <section class="panel">
    <h2>Lighthouse Scores (Median)</h2>
    <table>
      <thead><tr><th>Metric</th><th class="cell-num">Baseline</th><th class="cell-num">Current</th><th>Before / After</th><th class="cell-num">Delta</th></tr></thead>
      <tbody>${htmlMetricRows(comparison.scores)}</tbody>
    </table>
  </section>
  <section class="panel">
    <h2>Core Web Vitals (Median)</h2>
    <table>
      <thead><tr><th>Metric</th><th class="cell-num">Baseline</th><th class="cell-num">Current</th><th>Before / After</th><th class="cell-num">Delta</th></tr></thead>
      <tbody>${htmlMetricRows(comparison.vitals)}</tbody>
    </table>
  </section>
  <section class="panel">
    <h2>Initial Transfer Breakdown (Median)</h2>
    <table>
      <thead><tr><th>Resource</th><th class="cell-num">Baseline</th><th class="cell-num">Current</th><th>Before / After</th><th class="cell-num">Delta</th></tr></thead>
      <tbody>${htmlMetricRows(comparison.transfer)}</tbody>
    </table>
  </section>
  <footer>Generated by @ihyeon/perf-median · ${escapeHtml(comparison.comparedAt)}</footer>
</div>
</body>
</html>
`;
}
