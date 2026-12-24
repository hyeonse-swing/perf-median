import { comparisonPath, reportUrl } from '../core/privacy.js';
import { cpus } from 'node:os';
import { aggregateRuns, roundNumber } from '../core/stats.js';
import { computeEnvironmentFingerprint } from '../core/compare.js';
import {
  REPORT_SCHEMA_VERSION,
  type EnvironmentInfo,
  type PerfReport,
  type PerfRunSample,
  type Preset,
  type TransferBytes,
} from '../core/types.js';
import { findChromeBinary } from './chrome.js';
import { startCommandServer, startStaticServer, type StartedServer } from './server.js';

const dynamicImport = new Function('s', 'return import(s)') as <T>(specifier: string) => Promise<T>;

export interface MeasureOptions {
  url?: string;
  serveDir?: string;
  routePath?: string;
  cmd?: string;
  runs?: number;
  warmup?: number;
  preset?: Preset;
  chromePath?: string;
  toolVersion?: string;
  timeoutMs?: number;
  onProgress?: (event: { phase: 'warmup' | 'run'; index: number; total: number }) => void;
}

interface LhrAudit {
  numericValue?: number;
  scoreDisplayMode?: string;
  errorMessage?: string;
  details?: {
    items?: Array<Record<string, unknown>>;
  };
}

interface LhrLike {
  lighthouseVersion?: string;
  fetchTime?: string;
  environment?: { hostUserAgent?: string };
  categories?: Record<string, { score?: number | null } | undefined>;
  audits?: Record<string, LhrAudit | undefined>;
}

function score100(raw: number | null | undefined): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  return roundNumber(raw * 100, 1);
}

function auditUnavailable(audit: LhrAudit | undefined): boolean {
  return !audit || audit.scoreDisplayMode === 'error' || audit.scoreDisplayMode === 'notApplicable';
}

function numericAudit(lhr: LhrLike, id: string, decimals: number, minimumExclusive = false): number {
  const audit = lhr.audits?.[id];
  const raw = audit?.numericValue;
  if (!auditUnavailable(audit) && typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    const value = roundNumber(raw, decimals);
    if (!minimumExclusive || value > 0) return value;
  }
  const reason = audit?.errorMessage ?? (minimumExclusive ? 'expected a positive duration' : 'expected a finite measurement');
  throw new Error(`Lighthouse did not measure "${id}": ${reason}.`);
}

function transferItems(audit: LhrAudit | undefined): Array<Record<string, unknown> & { transferSize: number }> | undefined {
  const items = audit?.details?.items;
  if (!auditUnavailable(audit) && Array.isArray(items) && items.every(item => (
    typeof item?.transferSize === 'number' && Number.isFinite(item.transferSize) && item.transferSize >= 0
  ))) {
    return items as Array<Record<string, unknown> & { transferSize: number }>;
  }
}

function extractTransferBytes(lhr: LhrLike): TransferBytes {
  const out: TransferBytes = {
    total: 0,
    script: 0,
    stylesheet: 0,
    font: 0,
    image: 0,
    media: 0,
    document: 0,
    other: 0,
  };

  const summaryItems = transferItems(lhr.audits?.['resource-summary']);
  if (summaryItems && summaryItems.length > 0) {
    for (const item of summaryItems) {
      const resourceType = String(item.resourceType ?? '').toLowerCase();
      const size = Math.round(item.transferSize);
      if (resourceType === 'total') out.total = size;
      else if (resourceType === 'script') out.script = size;
      else if (resourceType === 'stylesheet') out.stylesheet = size;
      else if (resourceType === 'font') out.font = size;
      else if (resourceType === 'image') out.image = size;
      else if (resourceType === 'media') out.media = size;
      else if (resourceType === 'document') out.document = size;
      else if (resourceType === 'other' || resourceType === 'third-party') {
        if (resourceType === 'other') out.other += size;
      }
    }
    if (out.total === 0) {
      out.total = out.script + out.stylesheet + out.font + out.image + out.media + out.document + out.other;
    }
    return out;
  }

  const netItems = transferItems(lhr.audits?.['network-requests']);
  if (!netItems) {
    throw new Error('Lighthouse did not measure transfer bytes: expected resource-summary or network-requests with measured sizes.');
  }
  for (const item of netItems) {
    const size = Math.round(item.transferSize);
    const type = String(item.resourceType ?? '').toLowerCase();
    out.total += size;
    if (type === 'script') out.script += size;
    else if (type === 'stylesheet') out.stylesheet += size;
    else if (type === 'font') out.font += size;
    else if (type === 'image') out.image += size;
    else if (type === 'media') out.media += size;
    else if (type === 'document') out.document += size;
    else out.other += size;
  }

  return out;
}

export function extractRunSampleFromLhr(lhr: LhrLike, index: number): PerfRunSample {
  const perfScore = score100(lhr.categories?.performance?.score);
  if (perfScore === null) {
    throw new Error('Lighthouse did not return a numeric performance score.');
  }
  return {
    index,
    fetchedAt: typeof lhr.fetchTime === 'string' ? lhr.fetchTime : new Date().toISOString(),
    scores: {
      performance: perfScore,
      accessibility: score100(lhr.categories?.accessibility?.score),
      bestPractices: score100(lhr.categories?.['best-practices']?.score),
      seo: score100(lhr.categories?.seo?.score),
    },
    vitals: {
      fcpMs: numericAudit(lhr, 'first-contentful-paint', 1, true),
      lcpMs: numericAudit(lhr, 'largest-contentful-paint', 1, true),
      tbtMs: numericAudit(lhr, 'total-blocking-time', 1),
      cls: numericAudit(lhr, 'cumulative-layout-shift', 4),
      speedIndexMs: numericAudit(lhr, 'speed-index', 1),
    },
    transferBytes: extractTransferBytes(lhr),
  };
}

function parseBrowserVersion(userAgent: string): string {
  const match = /(?:Headless)?Chrom(?:e|ium)\/([0-9.]+)/i.exec(userAgent);
  return match ? `Chrome/${match[1]}` : userAgent || 'unknown';
}

function buildLighthouseConfig(preset: Preset): Record<string, unknown> {
  if (preset === 'desktop') {
    return {
      extends: 'lighthouse:default',
      settings: {
        formFactor: 'desktop',
        screenEmulation: {
          mobile: false,
          width: 1350,
          height: 940,
          deviceScaleFactor: 1,
          disabled: false,
        },
        throttling: {
          rttMs: 40,
          throughputKbps: 10 * 1024,
          cpuSlowdownMultiplier: 1,
          requestLatencyMs: 0,
          downloadThroughputKbps: 0,
          uploadThroughputKbps: 0,
        },
        onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
      },
    };
  }
  return {
    extends: 'lighthouse:default',
    settings: {
      formFactor: 'mobile',
      onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
    },
  };
}

export async function measureUrl(options: MeasureOptions): Promise<PerfReport> {
  const runsRequested = options.runs ?? 3;
  const warmupRuns = options.warmup ?? 0;
  const preset: Preset = options.preset ?? 'mobile';
  if (!Number.isInteger(runsRequested) || runsRequested < 1 || runsRequested > 25) {
    throw new Error('runs must be an integer between 1 and 25.');
  }
  if (!Number.isInteger(warmupRuns) || warmupRuns < 0 || warmupRuns > 5) {
    throw new Error('warmup must be an integer between 0 and 5.');
  }
  if (!options.url && !options.serveDir) {
    throw new Error('Provide either "url" or "serveDir" to measure.');
  }

  const discovery = await findChromeBinary(options.chromePath);
  if (!discovery.chromePath) {
    throw new Error(
      'No Chrome/Chromium binary found. Install Google Chrome, set CHROME_PATH, pass --chrome-path, or install Playwright Chromium.',
    );
  }

  let managedServer: StartedServer | undefined;
  let targetUrl: string;
  let targetPath: string;
  const runs: PerfRunSample[] = [];
  let browserUserAgent = '';
  let lighthouseVersion = 'unknown';

  try {
    if (options.serveDir) {
      managedServer = await startStaticServer(options.serveDir);
      const route = options.routePath ?? '/';
      targetUrl = new URL(route.startsWith('/') ? route : `/${route}`, managedServer.origin).href;
    } else {
      targetUrl = options.url!;
      if (options.cmd) {
        managedServer = await startCommandServer(options.cmd, targetUrl, { timeoutMs: options.timeoutMs });
      }
    }

    const parsedTarget = new URL(targetUrl);
    targetPath = comparisonPath(parsedTarget.pathname + parsedTarget.search + parsedTarget.hash);

    const chromeLauncher = await dynamicImport<{
      launch: (opts: Record<string, unknown>) => Promise<{ port: number; kill: () => Promise<void> | void }>;
    }>('chrome-launcher');
    const lhMod = await dynamicImport<{
      default: (url: string, flags: Record<string, unknown>, config: Record<string, unknown>) => Promise<{ lhr: LhrLike } | undefined>;
    }>('lighthouse');
    const lighthouse = lhMod.default;
    const lhConfig = buildLighthouseConfig(preset);

    const runOnce = async (): Promise<LhrLike> => {
      const chrome = await chromeLauncher.launch({
        chromePath: discovery.chromePath,
        chromeFlags: [
          '--headless=new',
          '--no-sandbox',
          '--disable-gpu',
          '--disable-dev-shm-usage',
        ],
        logLevel: 'error',
      });
      try {
        const result = await lighthouse(
          targetUrl,
          {
            port: chrome.port,
            logLevel: 'error',
            output: 'json',
          },
          lhConfig,
        );
        if (!result?.lhr) {
          throw new Error('Lighthouse returned an empty report.');
        }
        return result.lhr;
      } finally {
        await chrome.kill();
      }
    };

    for (let w = 0; w < warmupRuns; w++) {
      options.onProgress?.({ phase: 'warmup', index: w + 1, total: warmupRuns });
      await runOnce();
    }

    for (let i = 0; i < runsRequested; i++) {
      options.onProgress?.({ phase: 'run', index: i + 1, total: runsRequested });
      const lhr = await runOnce();
      if (!browserUserAgent && lhr.environment?.hostUserAgent) {
        browserUserAgent = lhr.environment.hostUserAgent;
      }
      if (lighthouseVersion === 'unknown' && lhr.lighthouseVersion) {
        lighthouseVersion = lhr.lighthouseVersion;
      }
      runs.push(extractRunSampleFromLhr(lhr, i + 1));
    }
  } finally {
    if (managedServer) {
      await managedServer.close();
    }
  }

  const baseEnv: Omit<EnvironmentInfo, 'fingerprint'> = {
    os: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    cpuCount: cpus().length,
    browserVersion: parseBrowserVersion(browserUserAgent),
    browserUserAgent,
    lighthouseVersion,
    preset,
    path: targetPath,
  };
  const environment: EnvironmentInfo = {
    ...baseEnv,
    fingerprint: computeEnvironmentFingerprint(baseEnv),
  };

  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    toolVersion: options.toolVersion ?? '0.1.5',
    measuredAt: new Date().toISOString(),
    url: reportUrl(targetUrl),
    path: targetPath,
    preset,
    runsRequested,
    warmupRuns,
    environment,
    runs,
    summary: aggregateRuns(runs),
  };
}
