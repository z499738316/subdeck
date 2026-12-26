// P2-C/D 测试专用临时实例 helper。
// 只使用 mkdtemp 数据目录、随机端口、随机管理员密码；生产代码零测试分支。
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { Database } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildChildEnv } from './fixture-instance.ts';
import { generateSecretKey } from '../../src/platform/crypto.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const STUB_ORIGIN = 'https://stub.example.com';
export const FETCH_STUB = path.join(root, 'test', 'helpers', 'p2cd-fetch-stub.ts');

export interface SyntheticRequestOptions {
  method?: string;
  body?: unknown;
  rawBody?: string | Buffer;
  headers?: Record<string, string>;
  auth?: boolean;
}

export interface SyntheticResponse {
  status: number;
  headers: Record<string, string>;
  buffer: Buffer;
  text: string;
  body: ParsedJson;
}

// 只读查询的默认行形状与 JSON 边界同口径：真实库副本测试把动态行当具体列使用，
// 冻结测试不可改；显式泛型调用仍可按行类型收窄。
export interface SyntheticQuery {
  all: <TRow = ParsedJson>(sql: string, params?: SQLInputValue[]) => TRow[];
  get: <TRow = ParsedJson>(sql: string, params?: SQLInputValue[]) => TRow | undefined;
}

export interface SyntheticInstance {
  baseUrl: string;
  dataDir: string;
  dbPath: string;
  pid: number | undefined;
  request: (pathname: string, options?: SyntheticRequestOptions) => Promise<SyntheticResponse>;
  login: (username?: string) => Promise<void>;
  query: SyntheticQuery;
  getLog: () => string;
  dispose: () => Promise<void>;
}

interface SyntheticRequestState {
  cookie: string;
}

interface StartSyntheticInstanceOptions {
  cwd?: string;
  preload?: boolean;
  preloadFile?: string;
  netLogPath?: string;
  silent?: boolean;
  dataDir?: string;
  password?: string;
  cleanup?: boolean;
  env?: Record<string, string>;
}

interface BuildInstanceEnvOptions {
  dataDir: string;
  port: number;
  password: string;
  preload?: boolean;
  preloadFile?: string;
  netLogPath?: string;
  env?: Record<string, string>;
}

export function freePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      // node:net server.address() 的联合收窄（TCP server 必为 AddressInfo）。
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

// HTTP JSON 边界：JSON.parse 的返回类型即该响应的真实边界类型。
function parseJson(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

type ParsedJson = ReturnType<typeof parseJson>;

const TEMP_INSTANCE_PREFIX = 'subdeck-p2cd-run-';
const OWNED_TEMP_MARKER = '.subdeck-temp-owned';
const repoDataDir = path.resolve(root, 'data');

function isInsideTmpDir(dir: string, tmpRoot: string = os.tmpdir()): boolean {
  const resolved = path.resolve(dir);
  const tempRoot = path.resolve(tmpRoot);
  return resolved !== tempRoot && resolved.startsWith(`${tempRoot}${path.sep}`);
}

/**
 * 删除本 helper 自建的临时数据目录：
 * 必须位于系统临时目录下、名称带自建前缀、lstat 为非 symlink 普通目录、且含所有权标记；
 * 外部传入目录/仓库 data/根/系统目录/未标记或符号链接目标一律不删。
 */
function removeOwnedSyntheticDir(dataDir: string): boolean {
  try {
    const resolved = path.resolve(dataDir);
    if (!isInsideTmpDir(resolved)) return false;
    if (!path.basename(resolved).startsWith(TEMP_INSTANCE_PREFIX)) return false;
    const stat = fs.lstatSync(resolved);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    const markerPath = path.join(resolved, OWNED_TEMP_MARKER);
    const markerStat = fs.lstatSync(markerPath);
    if (!markerStat.isFile() || markerStat.isSymbolicLink()) return false;
    fs.rmSync(resolved, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/** 创建带所有权标记的临时数据目录；标记写入失败立即清理并抛出。 */
function createOwnedSyntheticDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), TEMP_INSTANCE_PREFIX));
  try {
    fs.chmodSync(dir, 0o700);
    fs.writeFileSync(
      path.join(dir, OWNED_TEMP_MARKER),
      `${JSON.stringify({ version: 1, kind: 'p2cd-instance', pid: process.pid })}\n`,
    );
    return dir;
  } catch (err) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 清理失败不掩盖原始错误 */
    }
    throw err;
  }
}

/** 纵深防御：任何 DATA_DIR 都必须是系统临时目录下的普通目录，拒绝生产/仓库数据与符号链接。 */
function assertTempDataDir(dataDir: string): void {
  const candidate = path.resolve(dataDir);
  if (candidate === repoDataDir || candidate.startsWith(`${repoDataDir}${path.sep}`)) {
    throw new Error('临时数据目录不得指向仓库 data 目录');
  }
  const stat = fs.lstatSync(dataDir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('临时数据目录必须是普通目录（不得为符号链接或文件）');
  }
  const tempRoot = fs.realpathSync(os.tmpdir());
  const resolved = fs.realpathSync(dataDir);
  if (resolved === path.parse(resolved).root || resolved === path.resolve(os.homedir())) {
    throw new Error('临时数据目录必须是系统临时目录下的子目录');
  }
  if (resolved === repoDataDir || resolved.startsWith(`${repoDataDir}${path.sep}`)) {
    throw new Error('临时数据目录不得指向仓库 data 目录');
  }
  if (resolved !== tempRoot && !resolved.startsWith(`${tempRoot}${path.sep}`)) {
    throw new Error('临时数据目录必须在系统临时目录下');
  }
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

async function waitForReady(
  baseUrl: string,
  child: ChildProcess,
  getLog: () => string,
  { timeoutMs = 30_000, silent = false }: { timeoutMs?: number; silent?: boolean } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        silent
          ? `临时服务提前退出（${child.exitCode}，日志已抑制）`
          : `临时服务提前退出（${child.exitCode}）：\n${getLog()}`,
      );
    }
    try {
      const response = await fetch(`${baseUrl}/api/v1/auth/me`);
      if (response.ok) return;
    } catch {
      /* 服务尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(silent ? '临时服务未就绪（日志已抑制）' : `临时服务未就绪：\n${getLog()}`);
}

function makeReadOnlyQuery(dbPath: string): SyntheticQuery {
  return {
    all<TRow = ParsedJson>(sql: string, params: SQLInputValue[] = []): TRow[] {
      const db = new Database(dbPath, { readOnly: true });
      try {
        db.exec('PRAGMA busy_timeout=5000');
        db.exec('PRAGMA query_only=ON');
        return db.prepare(sql).all(...params) as TRow[];
      } finally {
        db.close();
      }
    },
    get<TRow = ParsedJson>(sql: string, params: SQLInputValue[] = []): TRow | undefined {
      const db = new Database(dbPath, { readOnly: true });
      try {
        db.exec('PRAGMA busy_timeout=5000');
        db.exec('PRAGMA query_only=ON');
        return db.prepare(sql).get(...params) as TRow | undefined;
      } finally {
        db.close();
      }
    },
  };
}

/** 请求失败消息只含 method 与错误类型：真实 slug/token 可能出现在 pathname 中。 */
export function requestFailureMessage(method: string, cause: Error): string {
  return `请求 ${method} 失败（${cause?.name || 'Error'}）`;
}

function makeRequester(baseUrl: string, state: SyntheticRequestState) {
  return async function request(
    pathname: string,
    { method = 'GET', body, rawBody, headers = {}, auth = true }: SyntheticRequestOptions = {},
  ): Promise<SyntheticResponse> {
    const requestHeaders: Record<string, string> = { ...headers };
    if (body !== undefined) requestHeaders['content-type'] = 'application/json';
    if (auth && state.cookie) requestHeaders.cookie = state.cookie;
    let response: Response;
    try {
      response = await fetch(`${baseUrl}${pathname}`, {
        method,
        headers: requestHeaders,
        // Node fetch 的 BodyInit 类型收窄：Buffer<ArrayBufferLike> 与 undici BodyInit
        // 的 ArrayBuffer 约束不兼容，运行期行为不变。
        body: (rawBody !== undefined
          ? rawBody
          : body === undefined
            ? undefined
            : JSON.stringify(body)) as BodyInit,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      const cause = err instanceof Error ? err : new Error(String(err));
      throw new Error(requestFailureMessage(method, cause), { cause: err });
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    const text = buffer.toString('utf8');
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      buffer,
      text,
      body: parseJson(text),
    };
  };
}

function makeLogin(baseUrl: string, state: SyntheticRequestState, password: string) {
  return async function login(username = 'admin'): Promise<void> {
    // 并发全量下实例重建后偶发就绪竞态（密码同步未完成/登录限流返回 401）：
    // 短退避重试最多 3 次；密码由测试自设，401 只会是竞态，重试不会掩盖真实故障。
    const delays = [300, 800, 1600];
    let lastError: Error = new Error('登录未执行');
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, delays[attempt - 1]));
      try {
        const response = await fetch(`${baseUrl}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username, password }),
        });
        if (!response.ok) throw new Error(`临时管理员登录失败（HTTP ${response.status}）`);
        const cookies = response.headers.getSetCookie?.() || [];
        state.cookie = String(cookies[0] || response.headers.get('set-cookie') || '').split(';')[0];
        if (!state.cookie) throw new Error('临时管理员登录未返回 cookie');
        return;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      }
    }
    throw lastError;
  };
}

async function shutdownChild(
  child: ChildProcess,
  cleanup: boolean,
  dataDir: string,
): Promise<void> {
  if (child.exitCode === null) {
    child.kill('SIGTERM');
    const exited = await waitForExit(child, 3000);
    if (!exited) child.kill('SIGKILL');
    await waitForExit(child, 2000);
  }
  if (cleanup) removeOwnedSyntheticDir(dataDir);
}

function collectLogs(child: ChildProcess): () => string {
  const logs: string[] = [];
  const append = (chunk: Buffer | string): void => {
    logs.push(String(chunk));
    if (logs.join('').length > 8000) logs.splice(0, logs.length - 4);
  };
  child.stdout?.on('data', append);
  child.stderr?.on('data', append);
  return () => logs.join('').slice(-4000);
}

const INSTANCE_ENV_ALLOWLIST = new Set([
  'SUBSTORE_API_URL',
  'SUBDECK_SYNTHETIC_ALLOW_ORIGIN',
  'SUBDECK_REALTEST_ALLOW_ORIGIN',
  'SUBDECK_REALTEST_STUB_LOG',
]);

/** 只允许测试明确需要的网络桩参数，拒绝覆盖数据目录/端口/密钥等进程关键 env。 */
function pickInstanceEnv(env: Record<string, string>): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const [key, value] of Object.entries(env || {})) {
    if (!INSTANCE_ENV_ALLOWLIST.has(key)) throw new Error(`测试 env 不允许设置 ${key}`);
    if (typeof value !== 'string' || !value) throw new Error(`测试 env ${key} 必须是非空字符串`);
    picked[key] = value;
  }
  return picked;
}

/** 组装子进程 env：fetch 桩 / 真库 preload / 网络计数三者互斥或受限。 */
function buildInstanceEnv({
  dataDir,
  port,
  password,
  preload,
  preloadFile,
  netLogPath,
  env,
}: BuildInstanceEnvOptions): Record<string, string | undefined> {
  const childEnv = buildChildEnv({ dataDir, port, password });
  if (preload && preloadFile) throw new Error('preload 与 preloadFile 不能同时设置');
  if (preload) {
    childEnv.NODE_OPTIONS = `--import ${pathToFileURL(FETCH_STUB).href}`;
  }
  if (preloadFile) {
    if (!path.isAbsolute(preloadFile)) throw new Error('preloadFile 必须是绝对路径');
    childEnv.NODE_OPTIONS = `--import ${pathToFileURL(preloadFile).href}`;
  }
  if (netLogPath) {
    if (!path.isAbsolute(netLogPath)) throw new Error('netLogPath 必须是绝对路径');
    const relative = path.relative(fs.realpathSync(dataDir), path.resolve(netLogPath));
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('netLogPath 必须位于临时数据目录内');
    }
    childEnv.SUBDECK_REALTEST_NET_LOG = netLogPath;
  }
  return { ...childEnv, ...pickInstanceEnv(env ?? {}) };
}

function makeDisposer(child: ChildProcess, cleanup: boolean, dataDir: string) {
  let disposed = false;
  return async function dispose(): Promise<void> {
    if (disposed) return;
    disposed = true;
    await shutdownChild(child, cleanup, dataDir);
  };
}

interface PreparedInstanceRuntime {
  dataDir: string;
  owned: boolean;
  dbPath: string;
  password: string;
  port: number;
}

function cleanupFailedInstance(
  child: ChildProcess | null,
  dataDir: string | null,
  owned: boolean,
  cleanup: boolean,
): void {
  try {
    child?.kill('SIGKILL');
  } catch {
    /* 已退出 */
  }
  // 只清理自身 mkdtemp 创建并带所有权标记的目录；外部传入目录绝不删除。
  if (!dataDir || !cleanup || !owned) return;
  removeOwnedSyntheticDir(dataDir);
}

async function prepareInstanceRuntime(
  providedDataDir: string,
  providedPassword: string,
  onCreated: (dataDir: string, owned: boolean) => void,
): Promise<PreparedInstanceRuntime> {
  const owned = !providedDataDir;
  let dataDir: string;
  if (owned) {
    dataDir = createOwnedSyntheticDir();
    onCreated(dataDir, true);
    assertTempDataDir(dataDir);
  } else {
    dataDir = providedDataDir;
    // 外部传入目录先校验，校验前不改权限/不写入、不登记失败清理。
    assertTempDataDir(dataDir);
    onCreated(dataDir, false);
  }
  const keyPath = path.join(dataDir, 'secret.key');
  if (!fs.existsSync(keyPath)) generateSecretKey(keyPath);
  const dbPath = path.join(dataDir, 'subdeck.db');
  const password = providedPassword || crypto.randomBytes(18).toString('base64url');
  const port = await freePort();
  return { dataDir, owned, dbPath, password, port };
}

/**
 * 启动一个隔离实例。
 * - cwd：server.js 所在目录（parity 用基线 worktree）
 * - preload：是否注入测试进程 fetch 桩（import/sync 成功路径）
 * - preloadFile：额外注入的绝对路径 preload（真库副本用网络/长定时器隔离）
 * - netLogPath：preload 网络拦截计数文件（必须位于 dataDir 内，仅真库副本用）
 * - silent：true 时丢弃子进程 stdio，失败信息不拼接日志（真库副本必须开启）
 * - dataDir：可选已备好的临时数据目录（真库副本），缺省 mkdtemp；调用方负责清理自身传入目录
 * - cleanup：dispose/失败时是否删除自身 mkdtemp 创建的临时目录（默认删除；外部传入 dataDir 永不删除）
 * - env：仅允许 SUBSTORE_API_URL / SUBDECK_* 桩参数的子进程环境覆盖
 * - 返回 request/login/query/dispose；dispose 必须放在 finally。
 */
export async function startSyntheticInstance({
  cwd = root,
  preload = true,
  preloadFile = '',
  netLogPath = '',
  silent = false,
  dataDir: providedDataDir = '',
  password: providedPassword = '',
  cleanup = true,
  env = {},
}: StartSyntheticInstanceOptions = {}): Promise<SyntheticInstance> {
  let dataDir: string | null = null;
  let ownedDataDir = false;
  let child: ChildProcess | null = null;
  try {
    const prep = await prepareInstanceRuntime(providedDataDir, providedPassword, (dir, owned) => {
      dataDir = dir;
      ownedDataDir = owned;
    });
    const { dbPath, password, port } = prep;
    const dir = prep.dataDir;
    const baseUrl = `http://127.0.0.1:${port}`;
    const childEnv = buildInstanceEnv({
      dataDir: dir,
      port,
      password,
      preload,
      preloadFile,
      netLogPath,
      env,
    });
    child = spawn(process.execPath, ['dist/server.js'], {
      cwd,
      env: childEnv,
      stdio: silent ? ['ignore', 'ignore', 'ignore'] : ['ignore', 'pipe', 'pipe'],
    });
    const startedChild = child;
    const getLog = silent ? () => '' : collectLogs(startedChild);
    const state: SyntheticRequestState = { cookie: '' };
    const dispose = makeDisposer(startedChild, cleanup && ownedDataDir, dir);
    await waitForReady(baseUrl, startedChild, getLog, { silent });
    return {
      baseUrl,
      dataDir: dir,
      dbPath,
      pid: startedChild.pid,
      request: makeRequester(baseUrl, state),
      login: makeLogin(baseUrl, state, password),
      query: makeReadOnlyQuery(dbPath),
      getLog,
      dispose,
    };
  } catch (err) {
    cleanupFailedInstance(child, dataDir, ownedDataDir, cleanup);
    throw err;
  }
}
