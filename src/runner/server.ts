import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

export interface StartedServer {
  origin: string;
  close(): Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export async function startStaticServer(rootDir: string): Promise<StartedServer> {
  const canonicalRoot = await realpath(rootDir);
  const rootStat = await lstat(canonicalRoot);
  if (!rootStat.isDirectory()) {
    throw new Error(`Static root is not a directory: ${rootDir}`);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      let pathname = decodeURIComponent(reqUrl.pathname);
      if (pathname.endsWith('/')) pathname += 'index.html';

      const lexical = path.resolve(canonicalRoot, `.${pathname}`);
      if (!isInside(canonicalRoot, lexical)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      let target = lexical;
      try {
        const st = await lstat(target);
        if (st.isDirectory()) {
          target = path.join(target, 'index.html');
        }
      } catch {
        // Check 404 below
      }

      let resolved: string;
      try {
        resolved = await realpath(target);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      if (!isInside(canonicalRoot, resolved)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      const body = await readFile(resolved);
      const ext = path.extname(resolved).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
        'Content-Length': String(body.length),
        'Cache-Control': 'no-store',
      });
      res.end(body);
    } catch {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal Server Error');
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${address.port}`;
  let closePromise: Promise<void> | null = null;

  return {
    origin,
    close: () => {
      if (!closePromise) {
        closePromise = new Promise<void>((resolve, reject) => {
          server.close(err => (err ? reject(err) : resolve()));
          server.closeAllConnections?.();
        });
      }
      return closePromise;
    },
  };
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise<void>(resolve => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function waitForUrlReady(
  url: string,
  timeoutMs = 30_000,
  options: { signal?: AbortSignal; pollIntervalMs?: number } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const pollIntervalMs = options.pollIntervalMs ?? 200;
  let lastError = 'No response';
  while (Date.now() < deadline) {
    if (options.signal?.aborted) {
      throw new Error(`Aborted waiting for ${url} to become ready.`);
    }
    try {
      const timeoutSignal = AbortSignal.timeout(Math.min(2_500, Math.max(250, deadline - Date.now())));
      const fetchSignal = options.signal ? AbortSignal.any([timeoutSignal, options.signal]) : timeoutSignal;
      const res = await fetch(url, { signal: fetchSignal });
      await res.body?.cancel().catch(() => {});
      if (res.status < 500) return;
      lastError = `HTTP ${res.status}`;
    } catch (error) {
      if (options.signal?.aborted) {
        throw new Error(`Aborted waiting for ${url} to become ready.`);
      }
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleepAbortable(pollIntervalMs, options.signal);
  }
  throw new Error(`Timed out waiting for ${url} to become ready (${lastError}).`);
}

function signalProcessTree(child: ChildProcess, signal: NodeJS.Signals): void {
  if (process.platform === 'win32') {
    if (child.pid) {
      execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {
        if (child.exitCode === null) {
          try {
            child.kill();
          } catch {
            // Process already exited
          }
        }
      });
      return;
    }
    try {
      child.kill();
    } catch {
      // Process already exited
    }
    return;
  }

  if (child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fallback to direct child signal if process group already ended
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Process already exited
  }
}

export async function startCommandServer(
  command: string,
  readyUrl: string,
  options: { cwd?: string; timeoutMs?: number } = {},
): Promise<StartedServer> {
  const parsed = new URL(readyUrl);
  const child: ChildProcess = spawn(command, {
    cwd: options.cwd ?? process.cwd(),
    shell: true,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'ignore', 'pipe'],
  });

  let stderrBuf = '';
  const MAX_STDERR = 2048;
  child.stderr?.on('data', (chunk: Buffer | string) => {
    if (stderrBuf.length < MAX_STDERR) {
      stderrBuf += chunk.toString();
      if (stderrBuf.length > MAX_STDERR) {
        stderrBuf = stderrBuf.slice(0, MAX_STDERR);
      }
    }
  });

  const readyAbort = new AbortController();
  let exited = false;
  let earlyExit: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  let spawnError: Error | null = null;

  child.once('error', err => {
    spawnError = err;
    exited = true;
    readyAbort.abort();
  });

  child.once('exit', (code, signal) => {
    exited = true;
    earlyExit = { code, signal };
    readyAbort.abort();
  });

  let closePromise: Promise<void> | null = null;
  const killChild = async () => {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      child.stderr?.destroy();
      if (exited || child.exitCode !== null || child.signalCode !== null) return;

      await new Promise<void>(resolve => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(forceTimer);
          clearTimeout(giveUpTimer);
          resolve();
        };

        child.once('exit', finish);
        signalProcessTree(child, 'SIGTERM');

        const forceTimer = setTimeout(() => {
          if (!exited && child.exitCode === null) {
            signalProcessTree(child, 'SIGKILL');
          }
        }, 2_500);

        const giveUpTimer = setTimeout(finish, 4_000);
      });
    })();
    return closePromise;
  };

  try {
    await waitForUrlReady(readyUrl, options.timeoutMs ?? 30_000, { signal: readyAbort.signal });
  } catch (error) {
    const exitBeforeKill = earlyExit as { code: number | null; signal: NodeJS.Signals | null } | null;
    const spawnErrBeforeKill = spawnError as Error | null;
    await killChild();
    if (spawnErrBeforeKill) {
      throw new Error(`Server command failed to start: ${spawnErrBeforeKill.message}`);
    }
    if (exitBeforeKill) {
      const { code, signal } = exitBeforeKill;
      const exitDesc = code !== null ? `code ${code}` : `signal ${signal ?? 'unknown'}`;
      const trimmedStderr = stderrBuf.trim();
      const stderrNote = trimmedStderr ? ` Stderr: ${trimmedStderr}` : '';
      throw new Error(`Server command exited early with ${exitDesc} before ${readyUrl} became ready.${stderrNote}`);
    }
    throw error;
  }

  return {
    origin: parsed.origin,
    close: killChild,
  };
}
