import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { moduleLogger, redactUrls } from './logger.js';
import { sleep } from '../shared/async.js';

/* ------------------------------------------------------------------ */
/* 内置订阅转换引擎                                                    */
/*                                                                     */
/* 把官方 sub-store.bundle.js 作为 Deck 容器的子进程启动，只监听         */
/* 127.0.0.1，不占用对外端口。Deck 通过内部 API 管理订阅并复用其全部     */
/* 解析器与客户端输出格式。                                            */
/* ------------------------------------------------------------------ */

const APP_ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
// 默认数据目录同 infra/paths，但不 import paths（避免 import 副作用）。
const DEFAULT_DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(APP_ROOT, 'data'));
const DEFAULT_BUNDLE_PATH = path.join(APP_ROOT, 'substore', 'sub-store.bundle.cjs');
const READY_TIMEOUT = 30 * 1000;
const READY_POLL_INTERVAL = 200;
const LOG_BUFFER_LINES = 60;
// SIGTERM→SIGKILL 升级窗口；SIGKILL 之后再有界等待 exit 事件，避免引用悬挂。
const DEFAULT_SIGKILL_AFTER_MS = 4000;
const SIGKILL_WAIT_MS = 1000;
const READY_TIMEOUT_SIGKILL_AFTER_MS = 1000;

type EngineProcess = ReturnType<typeof spawn>;

interface LastExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  at: string;
}

let child: EngineProcess | null = null;
let childUrl = '';
let stopping = false;
let restartTimer: NodeJS.Timeout | null = null;
let restartResetTimer: NodeJS.Timeout | null = null;
let restartAttempts = 0;
let logLines: string[] = [];
let lastExit: LastExit | null = null;
let readyOnce = false;

function enabled(): boolean {
  const flag = String(process.env.SUBSTORE_EMBEDDED ?? '')
    .trim()
    .toLowerCase();
  return !['false', '0', 'off', 'no'].includes(flag);
}

function bundlePath(): string {
  return path.resolve(process.env.SUBSTORE_BUNDLE_PATH || DEFAULT_BUNDLE_PATH);
}

function dataPath(): string {
  return path.resolve(process.env.SUBSTORE_DATA_DIR || path.join(DEFAULT_DATA_DIR, 'substore'));
}

function embedPort(): number {
  const port = Number(process.env.SUBSTORE_EMBED_PORT || 3100);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : 3100;
}

function embedHost(): string {
  return '127.0.0.1';
}

/** 子进程输出流 seam：只使用 setEncoding/on('data'|'end') 既有接口。 */
interface EngineStream {
  setEncoding(encoding: string): unknown;
  on(event: string, listener: (chunk: string) => void): unknown;
}

// 当前 logger：startEmbeddedSubStore 可注入（测试用），默认 module=substore；子进程原文经 redactUrls 去 URL 再截断。
const LOG_MODULE = 'substore';
const ENGINE_LOG_MAX = 500;
let substoreLogger = moduleLogger(LOG_MODULE);

function log(message: string, context?: Record<string, unknown>): void {
  substoreLogger.info(message, context);
}

/** 去除绝对路径（数据目录/ bundle/ 应用根/ cwd）与 URL，限长；用于 engine 日志与错误摘要。 */
export function sanitizeEmbeddedSubStoreText(value: unknown, maxLength = ENGINE_LOG_MAX): string {
  let text = redactUrls(value, maxLength);
  const roots = [dataPath(), bundlePath(), APP_ROOT, DEFAULT_DATA_DIR, process.cwd()];
  for (const root of roots) {
    if (!root) continue;
    text = text.split(root).join('[path]');
  }
  return text.replace(/(?:^|[\s"'(=])\/[^\s"')]+/g, (match) => {
    const prefix = match.startsWith('/') ? '' : match[0];
    return `${prefix}[path]`;
  });
}

function remember(line: unknown): void {
  const text = String(line || '').trimEnd();
  if (!text) return;
  logLines.push(text);
  if (logLines.length > LOG_BUFFER_LINES) logLines.shift();
  if (process.env.SUBSTORE_EMBEDDED_VERBOSE === '1') {
    substoreLogger.info(sanitizeEmbeddedSubStoreText(text), { source: 'engine' });
  }
}

function consume(stream: EngineStream): void {
  let pending = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    pending += chunk;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() || '';
    for (const line of lines) remember(line);
  });
  stream.on('end', () => {
    if (pending) remember(pending);
  });
}

async function probe(url: string): Promise<boolean> {
  try {
    const response = await fetch(`${url}/api/subs`, {
      signal: AbortSignal.timeout(1500),
      headers: { Accept: 'application/json' },
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function waitForReady(url: string, deadline: number): Promise<boolean> {
  while (Date.now() < deadline) {
    if (!child) {
      throw new Error('内嵌订阅引擎进程已退出');
    }
    if (await probe(url)) return true;
    await sleep(READY_POLL_INTERVAL);
  }
  return false;
}

/** 等待子进程退出；超时返回 false，并移除临时监听器。 */
function waitForExit(proc: EngineProcess, timeoutMs: number): Promise<boolean> {
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | null = null;
    const onExit = () => {
      if (timer) clearTimeout(timer);
      resolve(true);
    };
    proc.once('exit', onExit);
    timer = setTimeout(() => {
      proc.off('exit', onExit);
      resolve(false);
    }, timeoutMs);
    timer.unref?.();
  });
}

/**
 * SIGTERM → 等 exit → 超窗 SIGKILL → 有界等 exit。
 * 不提前丢失 child 引用；调用方在流程结束后再置空，保证 force 兜底仍能找到该进程。
 */
async function terminateChild(
  proc: EngineProcess | null,
  { sigkillAfterMs = DEFAULT_SIGKILL_AFTER_MS }: { sigkillAfterMs?: number } = {},
): Promise<void> {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  const windowMs =
    Number.isFinite(sigkillAfterMs) && sigkillAfterMs >= 0
      ? sigkillAfterMs
      : DEFAULT_SIGKILL_AFTER_MS;
  try {
    proc.kill('SIGTERM');
  } catch {
    return;
  }
  if (await waitForExit(proc, windowMs)) return;
  try {
    proc.kill('SIGKILL');
  } catch {
    return;
  }
  await waitForExit(proc, SIGKILL_WAIT_MS);
}

// 子进程只继承运行所需的白名单环境：第三方 bundle 不需要也不得拿到
// 管理员口令、可信代理密钥、Deck 数据目录/连接配置等敏感变量。
const ENV_ALLOWLIST = new Set([
  'PATH',
  'HOME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'TZ',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'NODE_ENV',
]);
const ENV_DENYLIST_PREFIXES = ['SUBDECK_', 'SUB_DECK_', 'FEISHU_', 'AWS_', 'GCP_', 'AZURE_'];
const ENV_DENYLIST_KEYS = new Set([
  'ADMIN_PASSWORD',
  'ADMIN_USERNAME',
  'PROXY_SECRET',
  'TRUST_PROXY',
  'TRUSTED_PROXY_SOCKET',
  'COOKIE_DOMAIN',
  'SECRET_KEY_PATH',
  'DATA_DIR',
  'SUBSTORE_API_URL',
  'SUBSTORE_EMBEDDED',
  'NODE_OPTIONS',
]);

type EnvMap = Record<string, string | undefined>;

/** 内嵌 Sub-Store 子进程环境：白名单 + SUB_STORE_* + 显式覆盖，绝不继承敏感变量。 */
export function buildEmbeddedSubStoreEnv(
  baseEnv: EnvMap = process.env,
  overrides: EnvMap = {},
): EnvMap {
  const env: EnvMap = {};
  for (const [key, value] of Object.entries(baseEnv || {})) {
    if (value === undefined) continue;
    if (ENV_ALLOWLIST.has(key) || key.startsWith('SUB_STORE_')) env[key] = value;
  }
  for (const key of Object.keys(env)) {
    if (ENV_DENYLIST_KEYS.has(key)) delete env[key];
    if (ENV_DENYLIST_PREFIXES.some((prefix) => key.startsWith(prefix))) delete env[key];
  }
  return { ...env, ...overrides };
}

function spawnEngine(url: string): EngineProcess {
  const env = buildEmbeddedSubStoreEnv(process.env, {
    NODE_ENV: 'production',
    SUB_STORE_DOCKER: 'true',
    SUB_STORE_BACKEND_API_HOST: embedHost(),
    SUB_STORE_BACKEND_API_PORT: String(embedPort()),
    SUB_STORE_DATA_BASE_PATH: dataPath(),
  });

  fs.mkdirSync(dataPath(), { recursive: true });

  const proc = spawn(process.execPath, ['--no-warnings', bundlePath()], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  consume(proc.stdout);
  consume(proc.stderr);
  proc.on('error', (err) => {
    remember(`进程启动失败：${sanitizeEmbeddedSubStoreText(err.message, 200)}`);
  });
  proc.on('exit', (code, signal) => {
    if (child === proc) child = null;
    lastExit = { code, signal, at: new Date().toISOString() };
    if (stopping) return;
    remember(`进程退出（code=${code ?? 'null'}, signal=${signal ?? 'null'}）`);
    if (readyOnce) scheduleRestart();
    else remember('启动未完成，不再自动重启');
  });
  log('转换核心已启动', { host: new URL(url).host });
  return proc;
}

function scheduleRestart(): void {
  if (stopping || restartTimer) return;
  restartAttempts += 1;
  const delayMs = Math.min(30 * 1000, 1000 * 2 ** Math.min(restartAttempts - 1, 5));
  log('转换核心异常退出，稍后重启', { delaySeconds: Math.round(delayMs / 1000) });
  restartTimer = setTimeout(async () => {
    restartTimer = null;
    if (stopping) return;
    try {
      await startEmbeddedSubStore({ quiet: true });
    } catch (err) {
      // 边界：catch 变量按既有 message 视图读取（断言不改变运行期取值）。
      const error = err as { message?: unknown } | null | undefined;
      log('转换核心重启失败', { error: sanitizeEmbeddedSubStoreText(error?.message ?? err, 200) });
      scheduleRestart();
    }
  }, delayMs);
  restartTimer.unref?.();
}

interface StartEmbeddedOptions {
  quiet?: boolean;
  logger?: unknown;
  readyTimeoutMs?: number;
}

/**
 * 启动内置转换核心。成功时返回内部 API 地址；未启用、缺少 bundle 或
 * 启动失败时返回 null，由调用方决定是否回退到外部 SUBSTORE_API_URL。
 */
export async function startEmbeddedSubStore({
  quiet = false,
  logger,
  readyTimeoutMs = READY_TIMEOUT,
}: StartEmbeddedOptions = {}): Promise<string | null> {
  if (logger) substoreLogger = moduleLogger(LOG_MODULE, logger);
  if (!enabled()) return null;
  if (child) return childUrl;

  const file = bundlePath();
  if (!fs.existsSync(file)) {
    if (!quiet) {
      log('未找到转换核心', { reason: 'bundle_missing' });
      log('订阅转换核心不可用', { hint: 'set_bundle_path_or_external_engine' });
    }
    return null;
  }

  stopping = false;
  const url = `http://${embedHost()}:${embedPort()}`;
  logLines = [];
  readyOnce = false;
  const proc = spawnEngine(url);
  child = proc;
  childUrl = url;

  let ready;
  try {
    ready = await waitForReady(url, Date.now() + readyTimeoutMs);
  } catch (err) {
    if (child === proc) child = null;
    childUrl = '';
    throw err;
  }
  if (!ready) {
    // 超时同样要等子进程真正退出：忽略 SIGTERM 时 1 秒后 SIGKILL，避免留下孤儿。
    await terminateChild(proc, { sigkillAfterMs: READY_TIMEOUT_SIGKILL_AFTER_MS });
    if (child === proc) child = null;
    childUrl = '';
    throw new Error('内嵌订阅引擎启动超时');
  }

  readyOnce = true;
  if (restartResetTimer) clearTimeout(restartResetTimer);
  // 连续崩溃时逐步退避；稳定运行 60 秒后重新计数。
  restartResetTimer = setTimeout(() => {
    restartResetTimer = null;
    if (child && !stopping) restartAttempts = 0;
  }, 60 * 1000);
  restartResetTimer.unref?.();
  if (!quiet) log('内嵌订阅引擎已就绪');
  return url;
}

export async function stopEmbeddedSubStore({
  sigkillAfterMs = DEFAULT_SIGKILL_AFTER_MS,
}: { sigkillAfterMs?: number } = {}): Promise<void> {
  stopping = true;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  if (restartResetTimer) {
    clearTimeout(restartResetTimer);
    restartResetTimer = null;
  }
  const proc = child;
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) {
    child = null;
    childUrl = '';
    return;
  }
  // child 引用保留到进程真正退出（exit 事件里置空），force 兜底仍能找到它。
  await terminateChild(proc, { sigkillAfterMs });
  if (child === proc) child = null;
  childUrl = '';
}

/**
 * 强制停止内嵌订阅引擎（5 秒兜底路径）：同步 SIGKILL，保证不留下孤儿进程。
 * 正常关闭优先用 stopEmbeddedSubStore()，它先 SIGTERM 再在 4 秒后 SIGKILL。
 */
export function forceStopEmbeddedSubStore(): void {
  stopping = true;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  if (restartResetTimer) {
    clearTimeout(restartResetTimer);
    restartResetTimer = null;
  }
  const proc = child;
  child = null;
  childUrl = '';
  if (!proc || proc.exitCode !== null) return;
  try {
    proc.kill('SIGKILL');
  } catch {
    /* ignore */
  }
}

export interface EmbeddedSubStoreStatus {
  enabled: boolean;
  running: boolean;
  url: string;
  bundle: string;
  dataDir: string;
  lastExit: LastExit | null;
}

export function getEmbeddedSubStoreStatus(): EmbeddedSubStoreStatus {
  // 状态仅内部/启动横幅读取；路径字段统一脱敏为 [path]，避免后续误接入接口/日志泄漏绝对路径。
  return {
    enabled: enabled(),
    running: Boolean(child),
    url: childUrl,
    bundle: sanitizeEmbeddedSubStoreText(bundlePath()),
    dataDir: sanitizeEmbeddedSubStoreText(dataPath()),
    lastExit,
  };
}
