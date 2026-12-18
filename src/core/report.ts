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
  <th scope="row" class="cell-label">${escapeHtml(item.label)}</th>
  <td class="cell-num">${escapeHtml(formatMetricValue(item.baseline.median, item.unit))}<span class="cell-sub">IQR ${escapeHtml(formatMetricValue(item.baseline.iqr, item.unit))}</span></td>
  <td class="cell-num">${escapeHtml(formatMetricValue(item.current.median, item.unit))}<span class="cell-sub">IQR ${escapeHtml(formatMetricValue(item.current.iqr, item.unit))}</span></td>
  <td class="cell-bars">
    <span class="sr-only">${escapeHtml(item.direction)}</span>
    <div class="bars" aria-hidden="true">
      <div class="bar-track"><div class="bar bar--base" style="width:${basePct.toFixed(1)}%"></div></div>
      <div class="bar-track"><div class="bar bar--cur bar--${item.direction}" style="width:${curPct.toFixed(1)}%"></div></div>
    </div>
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
    ? `<section class="panel panel--warn" aria-labelledby="heading-env-warnings">
<h2 id="heading-env-warnings">Environment Warnings</h2>
<ul>${comparison.environmentWarnings.map(w => `<li>${escapeHtml(w)}</li>`).join('')}</ul>
</section>`
    : '';

  const violationsBlock = comparison.budgetViolations.length
    ? `<section class="panel panel--fail" aria-labelledby="heading-budget-violations">
<h2 id="heading-budget-violations">Budget Violations (${comparison.budgetViolations.length})</h2>
<ul>${comparison.budgetViolations.map(v => `<li><strong>${escapeHtml(v.metric)}</strong> (${escapeHtml(v.kind)}): ${escapeHtml(v.message)}</li>`).join('')}</ul>
</section>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>@ihyeon/perf-median Report — ${statusText}</title>
<style>
  :root {
    --hds-paper: #faf9f6;
    --hds-surface: #ffffff;
    --hds-ink: #161614;
    --hds-muted: #52524d;
    --hds-line: #e4e2dc;
    --hds-accent: #1d4ed8;
    --hds-pass: #166534;
    --hds-pass-bg: #dcfce7;
    --hds-fail: #991b1b;
    --hds-fail-bg: #fee2e2;
    --hds-warn: #854d0e;
    --hds-warn-bg: #fef3c7;
    --hds-radius: 10px;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --hds-paper: #111110;
      --hds-surface: #1b1b19;
      --hds-ink: #f3f2ee;
      --hds-muted: #b0b0a8;
      --hds-line: #2d2d29;
      --hds-accent: #60a5fa;
      --hds-pass: #86efac;
      --hds-pass-bg: #123c24;
      --hds-fail: #fca5a5;
      --hds-fail-bg: #4c1111;
      --hds-warn: #fde68a;
      --hds-warn-bg: #4a2508;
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
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
  .wrap { max-width: 980px; margin: 0 auto; display: grid; gap: 20px; }
  .main { display: grid; gap: 20px; }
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
  thead th { color: var(--hds-muted); font-weight: 600; font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.03em; }
  tbody th.cell-label { color: var(--hds-ink); font-weight: 500; text-transform: none; font-size: 0.9rem; letter-spacing: normal; }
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
    <span class="badge ${statusClass}" role="status">${statusText}</span>
  </header>
  <main class="main">
    ${envBlock}
    ${violationsBlock}
    <section class="panel" aria-labelledby="heading-scores">
      <h2 id="heading-scores">Lighthouse Scores (Median)</h2>
      <table>
        <caption class="sr-only">Lighthouse median scores comparison</caption>
        <thead><tr><th scope="col">Metric</th><th scope="col" class="cell-num">Baseline</th><th scope="col" class="cell-num">Current</th><th scope="col">Before / After</th><th scope="col" class="cell-num">Delta</th></tr></thead>
        <tbody>${htmlMetricRows(comparison.scores)}</tbody>
      </table>
    </section>
    <section class="panel" aria-labelledby="heading-vitals">
      <h2 id="heading-vitals">Core Web Vitals (Median)</h2>
      <table>
        <caption class="sr-only">Core Web Vitals median comparison</caption>
        <thead><tr><th scope="col">Metric</th><th scope="col" class="cell-num">Baseline</th><th scope="col" class="cell-num">Current</th><th scope="col">Before / After</th><th scope="col" class="cell-num">Delta</th></tr></thead>
        <tbody>${htmlMetricRows(comparison.vitals)}</tbody>
      </table>
    </section>
    <section class="panel" aria-labelledby="heading-transfer">
      <h2 id="heading-transfer">Initial Transfer Breakdown (Median)</h2>
      <table>
        <caption class="sr-only">Initial transfer size breakdown comparison</caption>
        <thead><tr><th scope="col">Resource</th><th scope="col" class="cell-num">Baseline</th><th scope="col" class="cell-num">Current</th><th scope="col">Before / After</th><th scope="col" class="cell-num">Delta</th></tr></thead>
        <tbody>${htmlMetricRows(comparison.transfer)}</tbody>
      </table>
    </section>
  </main>
  <footer>Generated by @ihyeon/perf-median · ${escapeHtml(comparison.comparedAt)}</footer>
</div>
</body>
</html>
`;
}
