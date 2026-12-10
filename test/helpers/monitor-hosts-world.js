/*
 * 主机管理测试用隔离实例（R2-T-H- 前缀）。
 *
 * - 每个 world 使用独立 mkdtemp DATA_DIR + 随机端口，不读写仓库 data/；
 * - 可通过 providedDataDir 在同一数据目录上重启（secret.key 场景）；
 * - admin 登录只在本进程内保存 Cookie，不打印密码/ token；
 * - 提供只读查询与短写连接用于种子/断言，测试结束删除自己创建的临时目录。
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const HOST_NAME_PREFIX = 'R2-T-H-';
export const WORLD_PASSWORD = 'R2-T-H-password-123';
const CLEARED_ENV_KEYS = [
  'DATA_DIR',
  'PORT',
  'HOST',
  'TRUST_PROXY',
  'PROXY_SOCKET',
  'PROXY_SECRET',
  'ADMIN_PASSWORD',
  'ADMIN_USERNAME',
  'COOKIE_DOMAIN',
  'NODE_OPTIONS',
  'HOST_AGENT_ASSET_DIR',
  'VM_URL',
  'VM_ENABLED',
  'VM_QUEUE_MAX',
  'VM_LATENCY_OFFSET',
];
// 允许测试显式覆盖的进程关键变量之外的变量；DATA_DIR/端口/密钥等禁止覆盖。
const VM_ENV_KEYS = ['VM_URL', 'VM_ENABLED', 'VM_QUEUE_MAX', 'VM_LATENCY_OFFSET'];
const PROTECTED_ENV_KEYS = CLEARED_ENV_KEYS.filter(
  (key) => key !== 'HOST_AGENT_ASSET_DIR' && !VM_ENV_KEYS.includes(key),
);

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function buildServerEnv(dataDir, port, extra) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (CLEARED_ENV_KEYS.includes(key)) continue;
    env[key] = value;
  }
  return {
    ...env,
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: String(port),
    DATA_DIR: dataDir,
    ADMIN_PASSWORD: WORLD_PASSWORD,
    SUBSTORE_EMBEDDED: 'false',
    SUB_DECK_HOLIDAY_SCHEDULER: '0',
    SUB_DECK_MCP_SCHEDULER: '0',
    TRUST_PROXY: '',
    PROXY_SOCKET: '',
    PROXY_SECRET: '',
    ...extra,
  };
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

async function waitForReady(baseUrl, child, getLog) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`临时服务提前退出（${child.exitCode}）：\n${getLog()}`);
    }
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {
      /* 尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${getLog()}`);
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function makeRequester(baseUrl, state) {
  return async function request(
    pathname,
    { method = 'GET', body, rawBody, headers = {}, auth = true } = {},
  ) {
    const requestHeaders = { ...headers };
    if (body !== undefined && !requestHeaders['content-type']) {
      requestHeaders['content-type'] = 'application/json';
    }
    if (auth && state.cookie) requestHeaders.cookie = state.cookie;
    const response = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: requestHeaders,
      body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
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

async function login(baseUrl, state) {
  const response = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: WORLD_PASSWORD }),
  });
  if (!response.ok) throw new Error(`临时管理员登录失败（HTTP ${response.status}）`);
  const cookies = response.headers.getSetCookie?.() || [];
  state.cookie = String(cookies[0] || response.headers.get('set-cookie') || '').split(';')[0];
  if (!state.cookie) throw new Error('临时管理员登录未返回 cookie');
}

async function stopChild(child) {
  if (child.exitCode === null) {
    child.kill('SIGTERM');
    const exited = await waitForExit(child, 5000);
    if (!exited) child.kill('SIGKILL');
    await waitForExit(child, 2000);
  }
}

function makeWorldTools({ baseUrl, state, dataDir, dbPath }) {
  function withDb(callback) {
    const db = new Database(dbPath);
    db.exec('PRAGMA busy_timeout = 5000');
    try {
      return callback(db);
    } finally {
      db.close();
    }
  }
  function query(sql, params = []) {
    return withDb((db) => db.prepare(sql).all(...params));
  }
  function get(sql, params = []) {
    return withDb((db) => db.prepare(sql).get(...params));
  }
  function run(sql, params = []) {
    return withDb((db) => db.prepare(sql).run(...params));
  }
  /** 读取 DATA_DIR 下 db/wal/shm 的字节，用于扫描完整 token 明文。 */
  function databaseFileBuffers() {
    const buffers = [];
    for (const name of ['subdeck.db', 'subdeck.db-wal', 'subdeck.db-shm']) {
      try {
        buffers.push(fs.readFileSync(path.join(dataDir, name)));
      } catch {
        /* 文件不存在 */
      }
    }
    return buffers;
  }
  return {
    request: makeRequester(baseUrl, state),
    login: () => login(baseUrl, state),
    withDb,
    query,
    get,
    run,
    databaseFileBuffers,
  };
}

/**
 * 启动隔离实例。providedDataDir 用于在同一 DATA_DIR 上重启（不重复删除）。
 * env 仅追加服务端变量（如 HOST_AGENT_ASSET_DIR），与 PROTECTED_ENV_KEYS 同名会被拒绝。
 */
export async function startHostsWorld({ providedDataDir = '', env = {} } = {}) {
  for (const key of Object.keys(env)) {
    if (PROTECTED_ENV_KEYS.includes(key)) throw new Error(`测试 env 不允许覆盖 ${key}`);
  }
  const ownedDataDir = !providedDataDir;
  const dataDir = providedDataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-world-'));
  const port = await freePort();
  const logs = [];
  const child = spawn(process.execPath, ['--no-warnings', 'dist/server.js'], {
    cwd: root,
    env: buildServerEnv(dataDir, port, env),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const append = (chunk) => {
    logs.push(String(chunk));
    if (logs.join('').length > 8000) logs.splice(0, logs.length - 4);
  };
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  const getLog = () => logs.join('').slice(-4000);
  const baseUrl = `http://127.0.0.1:${port}`;
  const dbPath = path.join(dataDir, 'subdeck.db');
  const state = { cookie: '' };
  try {
    await waitForReady(baseUrl, child, getLog);
    await login(baseUrl, state);
  } catch (error) {
    child.kill('SIGKILL');
    if (ownedDataDir) fs.rmSync(dataDir, { recursive: true, force: true });
    throw error;
  }
  async function stop() {
    await stopChild(child);
  }
  async function dispose() {
    await stop();
    if (ownedDataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  }
  return {
    baseUrl,
    dataDir,
    dbPath,
    getLog,
    stop,
    dispose,
    ...makeWorldTools({ baseUrl, state, dataDir, dbPath }),
  };
}

/** 合法上报载荷（含新增可选字段）；overrides 覆盖/可设 undefined 删除字段。 */
export function buildReportPayload(overrides = {}) {
  const payload = {
    ts: Math.floor(Date.now() / 1000),
    cpu_pct: 10,
    load1: 0.1,
    load5: 0.2,
    load15: 0.3,
    mem_total_bytes: 8_000_000_000,
    mem_used_bytes: 3_200_000_000,
    disk_total_bytes: 100_000_000_000,
    disk_used_bytes: 25_000_000_000,
    net_rx_total_bytes: 100_000,
    net_tx_total_bytes: 200_000,
    uptime_seconds: 3600,
    os: 'Debian',
    os_version: '13',
    arch: 'amd64',
    ip: '203.0.113.10',
    agent_version: '9.9.9',
    cpu_cores: 4,
    virt: 'kvm',
    latency_ms: 12,
    packet_loss_pct: 0,
    ...overrides,
  };
  for (const key of Object.keys(payload)) {
    if (payload[key] === undefined) delete payload[key];
  }
  return payload;
}
