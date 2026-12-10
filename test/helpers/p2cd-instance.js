// P2-C/D 测试专用临时实例 helper。
// 只使用 mkdtemp 数据目录、随机端口、随机管理员密码；生产代码零测试分支。
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildChildEnv } from './fixture-instance.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const STUB_ORIGIN = 'https://stub.example.com';
export const FETCH_STUB = path.join(root, 'test', 'helpers', 'p2cd-fetch-stub.mjs');

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** 纵深防御：任何 DATA_DIR 都必须是系统临时目录下的目录，拒绝指向生产/仓库数据。 */
function assertTempDataDir(dataDir) {
  const tempRoot = fs.realpathSync(os.tmpdir());
  const resolved = fs.realpathSync(dataDir);
  if (resolved !== tempRoot && !resolved.startsWith(`${tempRoot}${path.sep}`)) {
    throw new Error('临时数据目录必须在系统临时目录下');
  }
}

function waitForExit(child, timeoutMs) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

async function waitForReady(baseUrl, child, getLog, { timeoutMs = 30_000, silent = false } = {}) {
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

function makeReadOnlyQuery(dbPath) {
  return {
    all(sql, params = []) {
      const db = new Database(dbPath, { readOnly: true });
      try {
        db.exec('PRAGMA query_only=ON');
        return db.prepare(sql).all(...params);
      } finally {
        db.close();
      }
    },
    get(sql, params = []) {
      const db = new Database(dbPath, { readOnly: true });
      try {
        db.exec('PRAGMA query_only=ON');
        return db.prepare(sql).get(...params);
      } finally {
        db.close();
      }
    },
  };
}

/** 请求失败消息只含 method 与错误类型：真实 slug/token 可能出现在 pathname 中。 */
export function requestFailureMessage(method, cause) {
  return `请求 ${method} 失败（${cause?.name || 'Error'}）`;
}

function makeRequester(baseUrl, state) {
  return async function request(
    pathname,
    { method = 'GET', body, rawBody, headers = {}, auth = true } = {},
  ) {
    const requestHeaders = { ...headers };
    if (body !== undefined) requestHeaders['content-type'] = 'application/json';
    if (auth && state.cookie) requestHeaders.cookie = state.cookie;
    let response;
    try {
      response = await fetch(`${baseUrl}${pathname}`, {
        method,
        headers: requestHeaders,
        body:
          rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new Error(requestFailureMessage(method, err), { cause: err });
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

function makeLogin(baseUrl, state, password) {
  return async function login(username = 'admin') {
    const response = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (!response.ok) throw new Error(`临时管理员登录失败（HTTP ${response.status}）`);
    const cookies = response.headers.getSetCookie?.() || [];
    state.cookie = String(cookies[0] || response.headers.get('set-cookie') || '').split(';')[0];
    if (!state.cookie) throw new Error('临时管理员登录未返回 cookie');
  };
}

async function shutdownChild(child, cleanup, dataDir) {
  if (child.exitCode === null) {
    child.kill('SIGTERM');
    const exited = await waitForExit(child, 3000);
    if (!exited) child.kill('SIGKILL');
    await waitForExit(child, 2000);
  }
  if (cleanup) fs.rmSync(dataDir, { recursive: true, force: true });
}

function collectLogs(child) {
  const logs = [];
  const append = (chunk) => {
    logs.push(String(chunk));
    if (logs.join('').length > 8000) logs.splice(0, logs.length - 4);
  };
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  return () => logs.join('').slice(-4000);
}

const INSTANCE_ENV_ALLOWLIST = new Set([
  'SUBSTORE_API_URL',
  'SUBDECK_SYNTHETIC_ALLOW_ORIGIN',
  'SUBDECK_REALTEST_ALLOW_ORIGIN',
  'SUBDECK_REALTEST_STUB_LOG',
]);

/** 只允许测试明确需要的网络桩参数，拒绝覆盖数据目录/端口/密钥等进程关键 env。 */
function pickInstanceEnv(env) {
  const picked = {};
  for (const [key, value] of Object.entries(env || {})) {
    if (!INSTANCE_ENV_ALLOWLIST.has(key)) throw new Error(`测试 env 不允许设置 ${key}`);
    if (typeof value !== 'string' || !value) throw new Error(`测试 env ${key} 必须是非空字符串`);
    picked[key] = value;
  }
  return picked;
}

/** 组装子进程 env：fetch 桩 / 真库 preload / 网络计数三者互斥或受限。 */
function buildInstanceEnv({ dataDir, port, password, preload, preloadFile, netLogPath, env }) {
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
  return { ...childEnv, ...pickInstanceEnv(env) };
}

function makeDisposer(child, cleanup, dataDir) {
  let disposed = false;
  return async function dispose() {
    if (disposed) return;
    disposed = true;
    await shutdownChild(child, cleanup, dataDir);
  };
}

/**
 * 启动一个隔离实例。
 * - cwd：server.js 所在目录（parity 用基线 worktree）
 * - preload：是否注入测试进程 fetch 桩（import/sync 成功路径）
 * - preloadFile：额外注入的绝对路径 preload（真库副本用网络/长定时器隔离）
 * - netLogPath：preload 网络拦截计数文件（必须位于 dataDir 内，仅真库副本用）
 * - silent：true 时丢弃子进程 stdio，失败信息不拼接日志（真库副本必须开启）
 * - dataDir：可选已备好的临时数据目录（真库副本），缺省 mkdtemp
 * - cleanup：dispose 时是否删除 dataDir（默认删除；只允许删临时目录）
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
} = {}) {
  const dataDir = providedDataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-p2cd-run-'));
  fs.chmodSync(dataDir, 0o700);
  assertTempDataDir(dataDir);
  const dbPath = path.join(dataDir, 'subdeck.db');
  const password = providedPassword || crypto.randomBytes(18).toString('base64url');
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const childEnv = buildInstanceEnv({
    dataDir,
    port,
    password,
    preload,
    preloadFile,
    netLogPath,
    env,
  });
  const child = spawn(process.execPath, ['dist/server.js'], {
    cwd,
    env: childEnv,
    stdio: silent ? ['ignore', 'ignore', 'ignore'] : ['ignore', 'pipe', 'pipe'],
  });
  const getLog = silent ? () => '' : collectLogs(child);
  const state = { cookie: '' };
  const dispose = makeDisposer(child, cleanup, dataDir);

  try {
    await waitForReady(baseUrl, child, getLog, { silent });
  } catch (err) {
    child.kill('SIGKILL');
    if (cleanup) fs.rmSync(dataDir, { recursive: true, force: true });
    throw err;
  }

  return {
    baseUrl,
    dataDir,
    dbPath,
    pid: child.pid,
    request: makeRequester(baseUrl, state),
    login: makeLogin(baseUrl, state, password),
    query: makeReadOnlyQuery(dbPath),
    getLog,
    dispose,
  };
}
