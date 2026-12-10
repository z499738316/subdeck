// 夹具隔离实例 helper：校验 manifest/哈希 → 复制到临时 DATA_DIR → 启动 server.js。
// 只读夹具原件；写操作只发生在临时副本上。
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { TOOL_NAME, TOOL_VERSION } from '../../tools/fixture/constants.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const FIXTURE_DIR = path.join(root, '.testdata');
export const FIXTURE_GENERATE_COMMAND =
  'node tools/fixture-snapshot.mjs --source <P0 快照 subdeck.db> --out .testdata';

// 清除继承的测试/服务前缀；显式传给子进程的变量在 buildChildEnv 之后设置，不受影响。
const CLEAR_ENV_PREFIXES = ['SUBDECK_', 'SUBSTORE_', 'SUB_DECK_', 'FEISHU_'];
const CLEAR_ENV_KEYS = new Set([
  'DATA_DIR',
  'SECRET_KEY_PATH',
  'PORT',
  'HOST',
  'TRUST_PROXY',
  'COOKIE_DOMAIN',
  'PROXY_SOCKET',
  'PROXY_SECRET',
  'TRUSTED_PROXY_SOCKET',
  'ADMIN_PASSWORD',
  'ADMIN_USERNAME',
  'NODE_OPTIONS',
]);

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let read = 0;
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export function fixtureExists(dir = FIXTURE_DIR) {
  return fs.existsSync(path.join(dir, 'manifest.json'));
}

/** manifest 里的文件名必须是夹具目录内直接普通文件，拒绝穿越/绝对路径/符号链接。 */
function safeFixtureFile(dir, fileName, label) {
  const name = String(fileName || '').trim();
  const unsafe =
    !name ||
    name === '.' ||
    name === '..' ||
    name.includes('/') ||
    name.includes('\\') ||
    path.isAbsolute(name);
  if (unsafe) throw new Error(`夹具 manifest ${label} 文件名非法`);
  const filePath = path.join(dir, name);
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`夹具 ${label} 不是普通文件`);
  if (path.dirname(fs.realpathSync(filePath)) !== fs.realpathSync(dir)) {
    throw new Error(`夹具 ${label} 不在夹具目录内`);
  }
  return filePath;
}

export function loadFixtureManifest(dir = FIXTURE_DIR) {
  const manifestPath = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest?.tool?.name !== TOOL_NAME || manifest?.tool?.version !== TOOL_VERSION) {
    throw new Error('夹具 manifest 的工具名或版本不匹配');
  }
  const dbPath = safeFixtureFile(dir, manifest.output?.db?.file || 'subdeck.db', 'DB');
  const keyPath = safeFixtureFile(
    dir,
    manifest.output?.secret_key?.file || 'secret.key',
    'secret.key',
  );
  if (sha256File(dbPath) !== manifest.output?.db?.sha256) throw new Error('夹具 DB 哈希不匹配');
  if (sha256File(keyPath) !== manifest.output?.secret_key?.sha256) {
    throw new Error('夹具 secret.key 哈希不匹配');
  }
  return { manifest, dbPath, keyPath };
}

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

export function buildChildEnv({ dataDir, port, password }) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (CLEAR_ENV_KEYS.has(key)) continue;
    if (CLEAR_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    env[key] = value;
  }
  return {
    ...env,
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: String(port),
    DATA_DIR: dataDir,
    SUBSTORE_EMBEDDED: 'false',
    SUB_DECK_MCP_SCHEDULER: '0',
    SUB_DECK_HOLIDAY_SCHEDULER: '0',
    TRUST_PROXY: '127.0.0.1',
    ADMIN_PASSWORD: password,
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

async function waitForHealth(baseUrl, child, getLog, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`临时服务提前退出（${child.exitCode}）：\n${getLog()}`);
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

function parseBody(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function prepareDataDir(fixtureDir) {
  const { manifest, dbPath, keyPath } = loadFixtureManifest(fixtureDir);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-fixture-run-'));
  fs.chmodSync(dataDir, 0o700);
  const tempDb = path.join(dataDir, 'subdeck.db');
  const tempKey = path.join(dataDir, 'secret.key');
  fs.copyFileSync(dbPath, tempDb);
  fs.copyFileSync(keyPath, tempKey);
  fs.chmodSync(tempDb, 0o600);
  fs.chmodSync(tempKey, 0o600);
  return { manifest, dataDir, tempDb, username: readAdminUsername(tempDb) };
}

function startChild({ dataDir, port, password, env }) {
  const logs = [];
  const child = spawn(process.execPath, ['dist/server.js'], {
    cwd: root,
    env: { ...buildChildEnv({ dataDir, port, password }), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const append = (chunk) => {
    logs.push(String(chunk));
    if (logs.join('').length > 8000) logs.splice(0, logs.length - 4);
  };
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  return { child, getLog: () => logs.join('').slice(-4000) };
}

function makeRequest(baseUrl, state) {
  return async (pathname, { method = 'GET', body, auth = true, headers = {} } = {}) => {
    const requestHeaders = { ...headers };
    if (body !== undefined) requestHeaders['content-type'] = 'application/json';
    if (auth && state.cookie) requestHeaders.cookie = state.cookie;
    const response = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: parseBody(text), text };
  };
}

function makeLogin(baseUrl, username, password, state) {
  return async () => {
    const response = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (!response.ok) throw new Error(`夹具管理员登录失败（HTTP ${response.status}）`);
    const cookies = response.headers.getSetCookie?.() || [];
    state.cookie = String(cookies[0] || '').split(';')[0];
    return Boolean(state.cookie);
  };
}

function makeReadOnlyQuery(tempDb) {
  return (sql, params = []) => {
    const db = new Database(tempDb, { readOnly: true });
    try {
      db.exec('PRAGMA query_only=ON');
      return db.prepare(sql).all(...params);
    } finally {
      db.close();
    }
  };
}

function makeDispose({ child, dataDir }) {
  let disposed = false;
  return async () => {
    if (disposed) return;
    disposed = true;
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      const exited = await waitForExit(child, 3000);
      if (!exited) child.kill('SIGKILL');
      await waitForExit(child, 2000);
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  };
}

export async function createFixtureInstance({ fixtureDir = FIXTURE_DIR, env = {} } = {}) {
  const { manifest, dataDir, tempDb, username } = prepareDataDir(fixtureDir);
  const password = crypto.randomBytes(18).toString('base64url');
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const { child, getLog } = startChild({ dataDir, port, password, env });
  const state = { cookie: '' };
  try {
    await waitForHealth(baseUrl, child, getLog);
  } catch (err) {
    child.kill('SIGKILL');
    fs.rmSync(dataDir, { recursive: true, force: true });
    throw err;
  }
  return {
    baseUrl,
    dataDir,
    pid: child.pid,
    manifest,
    prefix: `fixture-${crypto.randomBytes(4).toString('hex')}-`,
    request: makeRequest(baseUrl, state),
    login: makeLogin(baseUrl, username, password, state),
    queryReadOnly: makeReadOnlyQuery(tempDb),
    dispose: makeDispose({ child, dataDir }),
  };
}

function readAdminUsername(dbPath) {
  const db = new Database(dbPath, { readOnly: true });
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'admin_username'").get();
    return String(row?.value || 'admin');
  } finally {
    db.close();
  }
}
