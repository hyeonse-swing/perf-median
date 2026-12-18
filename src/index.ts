import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureUrl as measureUrlCore, type MeasureOptions } from './runner/measure.js';
import type { PerfReport } from './core/types.js';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const packageJson = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8')) as { version: string };

export const PACKAGE_VERSION = packageJson.version;

export function measureUrl(options: MeasureOptions): Promise<PerfReport> {
  return measureUrlCore({
    ...options,
    toolVersion: options.toolVersion ?? PACKAGE_VERSION,
  });
}

export * from './core/index.js';
export { findChromeBinary, type ChromeDiscovery, type FindChromeOptions } from './runner/chrome.js';
export { extractRunSampleFromLhr, type MeasureOptions } from './runner/measure.js';
export {
  startCommandServer,
  startStaticServer,
  waitForUrlReady,
  type StartedServer,
} from './runner/server.js';
