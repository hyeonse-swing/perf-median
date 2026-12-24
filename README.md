# @ihyeon/perf-median

Zero-server web performance median regression gate CLI and dual ESM/CJS API. Run Lighthouse N times under identical local conditions, compute median + IQR dispersion, break down initial transfer size by asset type, verify environment fingerprints, and fail CI on budget regressions.

> 한국어 문서는 [README.ko.md](https://github.com/hyeonse-swing/perf-median/blob/main/README.ko.md)를 참고하세요.

![@ihyeon/perf-median HTML comparison report with median, IQR, vitals, and asset transfer breakdown](https://raw.githubusercontent.com/hyeonse-swing/perf-median/main/docs/assets/perf-diff-report.png)

## Why `@ihyeon/perf-median`?

- **Noise-resistant medians + IQR:** Single Lighthouse runs fluctuate by 5–15 points due to CPU/network jitter. `@ihyeon/perf-median` executes N repeated runs (with optional warmup) and reports median, min, max, p25, p75, and IQR for every metric.
- **Transfer breakdown by resource type:** Separates `total`, `script`, `stylesheet`, `font`, `image`, `media`, `document`, and `other` bytes so you immediately know which asset type caused a regression.
- **Environment fingerprint checks:** Records OS, CPU count, Chrome version, Lighthouse version, preset, and route path. Comparing mismatched environments surfaces explicit warnings (or exits 1 with `--fail-on-env-mismatch`).
- **Zero-server CI gate:** Serve a static build (`--serve ./out`), boot a local server (`--cmd "npm run start"`), or measure any URL directly; compare baseline vs current JSON files and emit PR-ready Markdown, JSON, or a standalone dark/light HTML report.
- **Zero-dep `./core` subpath:** Import `@ihyeon/perf-median/core` for stats, budget evaluation, and report rendering without loading Lighthouse or Chrome.

## Quick Start

Check Node and Chrome/Chromium discovery:

```bash
npx -y @ihyeon/perf-median doctor
```

Measure a local static build 5 times (mobile preset):

```bash
npx -y @ihyeon/perf-median measure --serve ./out --runs 5 --warmup 1 --preset mobile --out ./perf-current.json
```

Compare baseline vs current against a budget file and emit a standalone HTML report:

```bash
npx -y @ihyeon/perf-median compare ./perf-baseline.json ./perf-current.json \
  --budget ./perf-budget.json \
  --format html \
  --out ./perf-diff.html
```

Example `perf-budget.json` (`perf-median/budget-1`):

```json
{
  "schemaVersion": "perf-median/budget-1",
  "minPerformanceScore": 90,
  "maxPerformanceDrop": 3,
  "maxLcpMs": 2500,
  "maxLcpDeltaMs": 250,
  "maxTotalTransferDeltaKB": 50,
  "maxScriptTransferDeltaKB": 30
}
```

Budget keys are case-sensitive. Unknown keys cause `compare` to exit with code `1` before writing a report. For example, `maxLCPMs` produces a diagnostic suggesting `maxLcpMs`. The API also rejects unknown keys when parsing or evaluating a budget.

If Lighthouse cannot measure a required vital or transfer size, `measure` stops and identifies the missing audit. Re-measure reports with missing values or zero FCP/LCP. Zero is a valid measured value for TBT, CLS, or transfer bytes. Optional Lighthouse scores may be absent from the report. A budget that sets a minimum for an unmeasured score fails and shows which metric is missing.

Exit codes: `0` = passed, `1` = budget violation (or runtime error), `2` = invalid CLI arguments.

## Programmatic API (ESM & CommonJS)

```ts
import { measureUrl, compareMeasurements, renderMarkdownReport } from '@ihyeon/perf-median';
// Or zero-dependency pure stats/compare/report helpers:
import { computeStats, evaluateBudget, renderHtmlReport } from '@ihyeon/perf-median/core';
```

## Requirements & Compatibility

- **Node.js:** `^22.19.0 || ^24.0.0 || >=26.0.0` (matches `lighthouse@13.9`)
- **Browser:** System Google Chrome/Chromium, `CHROME_PATH`, `--chrome-path`, or cached Playwright Chromium
- **Module Formats:** Dual ESM (`import`) and CommonJS (`require`) + full `.d.ts` declarations (`@ihyeon/perf-median` and `@ihyeon/perf-median/core`)

## License

MIT © Hyeonse Im

## Privacy and retention

Measurements use the requested address. Reports, comparisons and new environment fingerprints use a path without query parameters, fragments or recognized identifier segments. Use separate baselines for different variants. Recreate any baseline whose path contained private information. Keep raw Lighthouse files and terminal history private.

A redacted route uses a stable opaque comparison key to keep variants distinct. It is a pseudonym and can still link repeated visits.
