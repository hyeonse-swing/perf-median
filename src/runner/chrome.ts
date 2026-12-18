import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export interface ChromeDiscovery {
  chromePath: string | null;
  source: 'explicit' | 'env' | 'chrome-launcher' | 'playwright-cache' | 'missing';
}

export interface FindChromeOptions {
  getLauncherInstallations?: () => string[] | Promise<string[]>;
  platform?: NodeJS.Platform;
  homeDir?: string;
}

const dynamicImport = new Function('s', 'return import(s)') as <T>(specifier: string) => Promise<T>;

function revisionNumber(dirName: string): number {
  const num = Number(dirName.slice('chromium-'.length));
  return Number.isFinite(num) ? num : -1;
}

function findPlaywrightChromium(
  env: NodeJS.ProcessEnv = process.env,
  options: Pick<FindChromeOptions, 'platform' | 'homeDir'> = {},
): string | null {
  const platform = options.platform ?? process.platform;
  const home = options.homeDir ?? homedir();
  const roots: string[] = [];
  const pushRoot = (candidate: string | undefined) => {
    if (!candidate) return;
    if (!roots.includes(candidate)) roots.push(candidate);
  };

  if (env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== '0') {
    pushRoot(env.PLAYWRIGHT_BROWSERS_PATH);
  }
  if (platform === 'darwin') {
    pushRoot(path.join(home, 'Library', 'Caches', 'ms-playwright'));
  } else if (platform === 'win32') {
    if (env.LOCALAPPDATA) pushRoot(path.join(env.LOCALAPPDATA, 'ms-playwright'));
    pushRoot(path.join(home, 'AppData', 'Local', 'ms-playwright'));
  } else {
    if (env.XDG_CACHE_HOME) pushRoot(path.join(env.XDG_CACHE_HOME, 'ms-playwright'));
    pushRoot(path.join(home, '.cache', 'ms-playwright'));
  }

  for (const root of roots) {
    if (!existsSync(root)) continue;
    let entries: string[];
    try {
      entries = readdirSync(root)
        .filter(name => /^chromium-\d+$/.test(name))
        .sort((a, b) => revisionNumber(b) - revisionNumber(a));
    } catch {
      continue;
    }
    for (const dir of entries) {
      const base = path.join(root, dir);
      const candidates =
        platform === 'darwin'
          ? [
              path.join(base, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
              path.join(base, 'chrome-mac-arm64', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
              path.join(base, 'chrome-mac-x64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
              path.join(base, 'chrome-mac-x64', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
              path.join(base, 'chrome-mac', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
              path.join(base, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
            ]
          : platform === 'win32'
            ? [
                path.join(base, 'chrome-win64', 'chrome.exe'),
                path.join(base, 'chrome-win', 'chrome.exe'),
              ]
            : [
                path.join(base, 'chrome-linux64', 'chrome'),
                path.join(base, 'chrome-linux', 'chrome'),
              ];

      for (const candidate of candidates) {
        if (existsSync(candidate)) return path.resolve(candidate);
      }
    }
  }
  return null;
}

export async function findChromeBinary(
  explicitPath?: string,
  env: NodeJS.ProcessEnv = process.env,
  options: FindChromeOptions = {},
): Promise<ChromeDiscovery> {
  if (explicitPath) {
    if (!existsSync(explicitPath)) {
      throw new Error(`Explicit --chrome-path does not exist: ${explicitPath}`);
    }
    return { chromePath: path.resolve(explicitPath), source: 'explicit' };
  }

  if (env.CHROME_PATH && existsSync(env.CHROME_PATH)) {
    return { chromePath: path.resolve(env.CHROME_PATH), source: 'env' };
  }

  try {
    let installs: string[];
    if (options.getLauncherInstallations) {
      installs = await options.getLauncherInstallations();
    } else {
      const launcher = await dynamicImport<{ Launcher?: { getInstallations?: () => string[] } }>('chrome-launcher');
      installs = launcher.Launcher?.getInstallations?.() ?? [];
    }
    const hit = installs.find(p => typeof p === 'string' && existsSync(p));
    if (hit) {
      return { chromePath: path.resolve(hit), source: 'chrome-launcher' };
    }
  } catch {
    // Fallback to Playwright cache below
  }

  const pw = findPlaywrightChromium(env, options);
  if (pw) {
    return { chromePath: pw, source: 'playwright-cache' };
  }

  return { chromePath: null, source: 'missing' };
}
