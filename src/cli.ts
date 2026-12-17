import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  compareMeasurements,
  findChromeBinary,
  measureUrl,
  PACKAGE_VERSION,
  parseBudgetJson,
  parseReportJson,
  renderHtmlReport,
  renderMarkdownReport,
  type Preset,
} from './index.js';

const HELP_TEXT = `@ihyeon/perf-median v${PACKAGE_VERSION}

Zero-server web performance median regression gate CLI.

Usage:
  perf-median measure [--url <url> | --serve <dir>] [--path </route>] [--cmd <command>]
                      [--runs 3] [--warmup 0] [--preset mobile|desktop]
                      [--chrome-path <bin>] [--out <file.json>]
  perf-median compare <baseline.json> <current.json> [--budget <budget.json>]
                      [--format md|json|html] [--out <file>] [--fail-on-env-mismatch]
  perf-median doctor [--chrome-path <bin>] [--json]
  perf-median --version | -v
  perf-median --help | -h

Exit codes:
  0  Measurement completed or comparison passed all budget checks
  1  Budget threshold exceeded or runtime failure
  2  Invalid CLI arguments
`;

function parseFlag(
  argv: readonly string[],
  flag: string,
): { present: boolean; value?: string; missingValue?: boolean } {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === flag) {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) return { present: true, missingValue: true };
      return { present: true, value: next };
    }
    if (argv[i].startsWith(`${flag}=`)) {
      const value = argv[i].slice(flag.length + 1);
      if (!value) return { present: true, missingValue: true };
      return { present: true, value };
    }
  }
  return { present: false };
}

function parseIntFlag(
  argv: readonly string[],
  flag: string,
  fallback: number,
  io: { stderr: (s: string) => void },
): { ok: true; value: number } | { ok: false } {
  const f = parseFlag(argv, flag);
  if (!f.present) return { ok: true, value: fallback };
  if (f.missingValue || !f.value) {
    io.stderr(`Missing value for ${flag}.\n`);
    return { ok: false };
  }
  const num = Number(f.value);
  if (!Number.isInteger(num)) {
    io.stderr(`Invalid integer for ${flag}: ${f.value}\n`);
    return { ok: false };
  }
  return { ok: true, value: num };
}

async function writeTextFile(outPath: string, content: string): Promise<string> {
  const abs = path.resolve(outPath);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, content, 'utf8');
  return abs;
}

export async function main(
  argv: readonly string[],
  io: { stdout: (s: string) => void; stderr: (s: string) => void } = {
    stdout: s => process.stdout.write(s),
    stderr: s => process.stderr.write(s),
  },
): Promise<number> {
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    io.stdout(HELP_TEXT);
    return 0;
  }
  if (argv.includes('--version') || argv.includes('-v')) {
    io.stdout(`${PACKAGE_VERSION}\n`);
    return 0;
  }

  const command = argv[0];

  if (command === 'doctor') {
    const chromeFlag = parseFlag(argv, '--chrome-path');
    if (chromeFlag.missingValue) {
      io.stderr('Missing value for --chrome-path.\n');
      return 2;
    }
    const jsonMode = argv.includes('--json');
    try {
      const discovery = await findChromeBinary(chromeFlag.value);
      const report = {
        package: '@ihyeon/perf-median',
        version: PACKAGE_VERSION,
        node: process.version,
        platform: `${process.platform}-${process.arch}`,
        chromeFound: Boolean(discovery.chromePath),
        chromePath: discovery.chromePath,
        chromeSource: discovery.source,
      };
      if (jsonMode) {
        io.stdout(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        io.stdout(`@ihyeon/perf-median v${PACKAGE_VERSION} (Node ${process.version}, ${report.platform})\n`);
        io.stdout(
          `Chrome/Chromium: ${discovery.chromePath ? `OK (${discovery.source}) -> ${discovery.chromePath}` : 'MISSING (install Chrome, set CHROME_PATH, or install Playwright Chromium)'}\n`,
        );
      }
      return discovery.chromePath ? 0 : 1;
    } catch (error) {
      io.stderr(`${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  }

  if (command === 'measure') {
    const urlFlag = parseFlag(argv, '--url');
    const serveFlag = parseFlag(argv, '--serve');
    const pathFlag = parseFlag(argv, '--path');
    const cmdFlag = parseFlag(argv, '--cmd');
    const presetFlag = parseFlag(argv, '--preset');
    const chromeFlag = parseFlag(argv, '--chrome-path');
    const outFlag = parseFlag(argv, '--out');

    for (const [name, flag] of [
      ['--url', urlFlag],
      ['--serve', serveFlag],
      ['--path', pathFlag],
      ['--cmd', cmdFlag],
      ['--preset', presetFlag],
      ['--chrome-path', chromeFlag],
      ['--out', outFlag],
    ] as const) {
      if (flag.missingValue) {
        io.stderr(`Missing value for ${name}.\n`);
        return 2;
      }
    }

    if (!urlFlag.value && !serveFlag.value) {
      io.stderr('measure requires either --url <url> or --serve <dir>.\n');
      return 2;
    }
    const preset = (presetFlag.value ?? 'mobile') as Preset;
    if (preset !== 'mobile' && preset !== 'desktop') {
      io.stderr(`Invalid --preset "${preset}". Expected "mobile" or "desktop".\n`);
      return 2;
    }

    const runsParsed = parseIntFlag(argv, '--runs', 3, io);
    if (!runsParsed.ok) return 2;
    const warmupParsed = parseIntFlag(argv, '--warmup', 0, io);
    if (!warmupParsed.ok) return 2;

    try {
      const report = await measureUrl({
        url: urlFlag.value,
        serveDir: serveFlag.value,
        routePath: pathFlag.value,
        cmd: cmdFlag.value,
        runs: runsParsed.value,
        warmup: warmupParsed.value,
        preset,
        chromePath: chromeFlag.value,
        onProgress: ev => {
          io.stderr(`[perf-median] ${ev.phase} ${ev.index}/${ev.total}...\n`);
        },
      });
      const jsonText = `${JSON.stringify(report, null, 2)}\n`;
      if (outFlag.value) {
        const saved = await writeTextFile(outFlag.value, jsonText);
        io.stderr(`[perf-median] Saved report to ${saved}\n`);
      }
      io.stdout(jsonText);
      return 0;
    } catch (error) {
      io.stderr(`Measurement failed: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  }

  if (command === 'compare') {
    const budgetFlag = parseFlag(argv, '--budget');
    const formatFlag = parseFlag(argv, '--format');
    const outFlag = parseFlag(argv, '--out');
    for (const [name, flag] of [
      ['--budget', budgetFlag],
      ['--format', formatFlag],
      ['--out', outFlag],
    ] as const) {
      if (flag.missingValue) {
        io.stderr(`Missing value for ${name}.\n`);
        return 2;
      }
    }

    const positionals: string[] = [];
    for (let i = 1; i < argv.length; i++) {
      const token = argv[i];
      if (token === '--budget' || token === '--format' || token === '--out') {
        i++;
        continue;
      }
      if (token.startsWith('-')) continue;
      positionals.push(token);
    }

    if (positionals.length < 2) {
      io.stderr('Usage: perf-median compare <baseline.json> <current.json> [--budget <file>] [--format md|json|html] [--out <file>]\n');
      return 2;
    }

    const format = formatFlag.value ?? 'md';
    if (!['md', 'json', 'html'].includes(format)) {
      io.stderr(`Invalid --format "${format}". Expected "md", "json", or "html".\n`);
      return 2;
    }

    try {
      const [baseRaw, curRaw] = await Promise.all([
        readFile(path.resolve(positionals[0]), 'utf8'),
        readFile(path.resolve(positionals[1]), 'utf8'),
      ]);
      const baseline = parseReportJson(baseRaw);
      const current = parseReportJson(curRaw);
      const budget = budgetFlag.value
        ? parseBudgetJson(await readFile(path.resolve(budgetFlag.value), 'utf8'))
        : undefined;

      const comparison = compareMeasurements(baseline, current, {
        budget,
        failOnEnvMismatch: argv.includes('--fail-on-env-mismatch'),
      });

      const output =
        format === 'json'
          ? `${JSON.stringify(comparison, null, 2)}\n`
          : format === 'html'
            ? renderHtmlReport(comparison)
            : renderMarkdownReport(comparison);

      if (outFlag.value) {
        const saved = await writeTextFile(outFlag.value, output);
        io.stderr(`[perf-median] Saved ${format} report to ${saved}\n`);
      } else {
        io.stdout(output);
      }
      return comparison.passed ? 0 : 1;
    } catch (error) {
      io.stderr(`Comparison failed: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  }

  io.stderr(`Unknown command "${command}". Run "perf-median --help" for usage.\n`);
  return 2;
}
