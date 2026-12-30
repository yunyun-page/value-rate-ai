import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { open, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Browser } from 'playwright';

const SYSTEM_CHROMIUM_PATHS = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

const MAX_LOG_CHARS = 4_000;
const LOCK_RETRY_MS = 150;
const STALE_LOCK_MS = 90_000;

export interface AstroTestServer {
  baseUrl: string;
  close: () => Promise<void>;
}

async function getFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Failed to allocate a free TCP port')));
        return;
      }
      const { port } = address;
      server.close(() => resolvePort(port));
    });
  });
}

function appendTail(current: string, chunk: Buffer | string): string {
  const next = current + chunk.toString();
  return next.length > MAX_LOG_CHARS ? next.slice(-MAX_LOG_CHARS) : next;
}

function formatLogs(stdout: string, stderr: string): string {
  const parts: string[] = [];
  if (stderr.trim()) parts.push(`stderr:\n${stderr.trim()}`);
  if (stdout.trim()) parts.push(`stdout:\n${stdout.trim()}`);
  return parts.length > 0 ? `\n${parts.join('\n')}` : '';
}

async function acquireStartupLock(cwd: string, timeoutMs = STALE_LOCK_MS): Promise<() => Promise<void>> {
  const hash = createHash('sha256').update(cwd).digest('hex').slice(0, 12);
  const lockPath = join(tmpdir(), `valuerate-astro-dev-${hash}.lock`);
  const deadline = Date.now() + timeoutMs;

  while (true) {
    try {
      const handle = await open(lockPath, 'wx');
      await handle.writeFile(String(process.pid));
      await handle.close();
      return async () => {
        await rm(lockPath, { force: true }).catch(() => {});
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      // Windows에서 파일이 잠겨 있으면 EPERM이 반환될 수 있어 재시도로 처리합니다.
      if (code !== 'EEXIST' && code !== 'EPERM') throw err;

      try {
        const info = await stat(lockPath);
        if (Date.now() - info.mtimeMs > STALE_LOCK_MS) {
          await rm(lockPath, { force: true }).catch(() => {});
          continue;
        }
      } catch {
        continue;
      }

      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for Astro dev startup lock at ${lockPath}`);
      }
      await new Promise((r) => setTimeout(r, LOCK_RETRY_MS));
    }
  }
}

async function stopProcess(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return;

  await new Promise<void>((resolveExit) => {
    const onExit = () => {
      clearTimeout(timer);
      resolveExit();
    };
    proc.once('exit', onExit);
    const timer = setTimeout(() => {
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill('SIGKILL');
      }
    }, 3_000);
    timer.unref();
    proc.kill('SIGTERM');
  });
}

async function waitForServer(
  url: string,
  proc: ChildProcess,
  getLogs: () => string,
  timeoutMs: number
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;

  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`Astro dev server exited early with code ${proc.exitCode}${getLogs()}`);
    }
    try {
      const res = await fetch(url);
      if (res.ok) return;
      lastError = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  throw new Error(`Timed out waiting for Astro dev server at ${url}: ${String(lastError)}${getLogs()}`);
}

export async function startAstroTestServer(options?: { timeoutMs?: number }): Promise<AstroTestServer> {
  const timeoutMs = options?.timeoutMs ?? 45_000;
  const cwd = process.cwd();
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const astroBin = resolve(cwd, 'node_modules/astro/bin/astro.mjs');
  const viteCacheDir = join(tmpdir(), `valuerate-vite-${process.pid}-${port}`);

  let stdoutTail = '';
  let stderrTail = '';
  let proc: ChildProcess | undefined;

  // Windows처럼 Astro dev 시작이 느린 환경에서 테스트 파일 간 직렬화 대기 시간을 확보합니다.
  const releaseLock = await acquireStartupLock(cwd, 300_000);
  try {
    proc = spawn(
      process.execPath,
      [astroBin, 'dev', '--root', 'apps/web', '--host', '127.0.0.1', '--port', String(port), '--ignore-lock'],
      {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ASTRO_TELEMETRY_DISABLED: '1',
        ASTRO_TEST_VITE_CACHE_DIR: viteCacheDir,
      },
    });

    proc.stdout?.on('data', (chunk: Buffer) => {
      stdoutTail = appendTail(stdoutTail, chunk);
    });
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = appendTail(stderrTail, chunk);
    });

    await waitForServer(`${baseUrl}/`, proc, () => formatLogs(stdoutTail, stderrTail), timeoutMs);
  } catch (err) {
    if (proc) {
      await stopProcess(proc).catch(() => {});
    }
    await rm(viteCacheDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  } finally {
    await releaseLock();
  }

  const serverProc = proc;
  return {
    baseUrl,
    close: async () => {
      await stopProcess(serverProc).catch(() => {});
      await rm(viteCacheDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

export async function launchTestBrowser(): Promise<Browser> {
  const envExecutable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (envExecutable) {
    return chromium.launch({
      headless: true,
      executablePath: envExecutable,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
  }

  try {
    return await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
  } catch (err) {
    const systemPath = SYSTEM_CHROMIUM_PATHS.find((p) => existsSync(p));
    if (!systemPath) {
      throw err;
    }
    return chromium.launch({
      headless: true,
      executablePath: systemPath,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
  }
}
