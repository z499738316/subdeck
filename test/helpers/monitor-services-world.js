/*
 * 服务监控测试世界（唯一前缀 R2-T-MON-<进程随机段>-）。
 *
 * npm test 会以多进程并行运行测试文件并共享同一个 DATA_DIR；若多个进程同时
 * 首次导入 src/db.js，SQLite 迁移会互相抢写锁（database is locked）。
 * 本 helper 在导入任何 src 模块前先拿 DATA_DIR 内的跨进程文件锁，串行完成
 * db 初始化/迁移后才释放。测试文件必须只从本 helper 拿 src 能力（不直接
 * 静态 import src/*），否则会在 helper 等待锁期间触发无锁迁移。
 *
 * 清理只删本进程前缀的行，不碰其他 worker/生产数据。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Readable } from 'node:stream';

export const TEST_PREFIX = 'R2-T-MON-';
const PROCESS_TAG = Math.random().toString(36).slice(2, 7);
export const PROCESS_PREFIX = `${TEST_PREFIX}${PROCESS_TAG}-`;

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
const LOCK_PATH = path.join(DATA_DIR, '.monitor-services-world.lock');
const LOCK_TIMEOUT_MS = 180_000;
const LOCK_STALE_MS = 120_000;

async function acquireMigrationLock() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      const handle = fs.openSync(LOCK_PATH, 'wx');
      fs.writeSync(handle, String(process.pid));
      fs.closeSync(handle);
      return;
    } catch (err) {
      if (err?.code !== 'EEXIST') {
        throw new Error('测试 DB 初始化锁打开失败', { cause: err });
      }
      try {
        const stat = fs.statSync(LOCK_PATH);
        if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) fs.rmSync(LOCK_PATH, { force: true });
      } catch {
        /* 锁文件可能刚被释放 */
      }
      if (Date.now() > deadline) throw new Error('测试 DB 初始化锁等待超时', { cause: err });
      await delay(10);
    }
  }
}

function releaseMigrationLock() {
  try {
    fs.rmSync(LOCK_PATH, { force: true });
  } catch {
    /* ignore */
  }
}

/*
 * 迁移后仍持有锁直到进程退出：并行测试文件的运行期写（cleanup/insert）也会持写锁，
 * 若此时另一个进程刚开始无 busy_timeout 的迁移，仍会 SQLITE_BUSY。整文件串行最稳。
 */
process.once('exit', releaseMigrationLock);

// 默认关闭 VM 集成，避免外部环境变量让全量测试向真实 VM 写入；
// 需要真实 VM 的用例调用 configureVmForTest 显式开启并在结束时 disableVmForTest。
if (process.env.SUBDECK_TEST_KEEP_VM_ENV !== '1') {
  delete process.env.VM_URL;
  delete process.env.VM_QUEUE_MAX;
  delete process.env.VM_LATENCY_OFFSET;
  process.env.VM_ENABLED = '0';
}

const MODULE_URLS = {
  db: '../../src/db.js',
  body: '../../src/http/body.js',
  handlers: '../../src/modules/monitor-services/handlers.js',
  store: '../../src/modules/monitor-services/store.js',
  scheduler: '../../src/modules/monitor-services/scheduler.js',
  probeHttp: '../../src/modules/monitor-services/probe-http.js',
  probeTcp: '../../src/modules/monitor-services/probe-tcp.js',
  probePing: '../../src/modules/monitor-services/probe-ping.js',
  notify: '../../src/modules/monitor-services/notify.js',
  statusPage: '../../src/modules/monitor-services/public-status-page-legacy.js',
  notifications: '../../src/notifications.js',
  vm: '../../src/modules/vm-metrics/service.js',
};

const loaded = {};
await acquireMigrationLock();
for (const [key, url] of Object.entries(MODULE_URLS)) {
  loaded[key] = await import(url);
}

export const { db, deleteSetting, DB_PATH } = loaded.db;
export const { readJson } = loaded.body;
export const { createMonitorHandlers } = loaded.handlers;
export const store = loaded.store;
export const { STATUS_PAGE_KEYS } = loaded.store;
export const { runDueMonitors, resetSchedulerForTest, pokeMonitor } = loaded.scheduler;
export const { probeHttp } = loaded.probeHttp;
export const { probeTcp } = loaded.probeTcp;
export const {
  detectPingCapability,
  ensurePingCapability,
  probePing,
  resetPingCapabilityForTest,
  setPingCapabilityForTest,
} = loaded.probePing;
export const { processStatusNotification } = loaded.notify;
export const { createMonitorStatusPageHandler } = loaded.statusPage;
export const { createChannel, setNotificationTimingForTest, waitForNotificationsIdle } =
  loaded.notifications;
export const vmMetrics = loaded.vm;

/** 服务侧真实 VM 用例：显式开启/关闭并重置模块单例配置与 writer。 */
export function configureVmForTest({ url, queueMax, latencyOffset } = {}) {
  process.env.VM_ENABLED = '1';
  process.env.VM_URL = url || 'http://127.0.0.1:8428';
  if (queueMax === undefined) delete process.env.VM_QUEUE_MAX;
  else process.env.VM_QUEUE_MAX = String(queueMax);
  if (latencyOffset === undefined) delete process.env.VM_LATENCY_OFFSET;
  else process.env.VM_LATENCY_OFFSET = String(latencyOffset);
  loaded.vm.resetVmConfigForTest();
  loaded.vm.resetVmWriterForTest();
}

export function disableVmForTest() {
  process.env.VM_ENABLED = '0';
  delete process.env.VM_URL;
  delete process.env.VM_QUEUE_MAX;
  delete process.env.VM_LATENCY_OFFSET;
  loaded.vm.resetVmConfigForTest();
  loaded.vm.resetVmWriterForTest();
}

// 并行进程共享 DB：运行期写操作等待锁，而不是立即 SQLITE_BUSY。
db.exec('PRAGMA busy_timeout = 10000');

export function isOwnName(name) {
  return String(name || '').startsWith(PROCESS_PREFIX);
}

/** 名称总长 ≤32：前缀 15 + 标签 6 + 随机 8。 */
export function uniqueName(label) {
  const short = String(label || '')
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 6);
  return `${PROCESS_PREFIX}${short}${Math.random().toString(36).slice(2, 10)}`;
}

/** 只包含本进程数据的 store 投影，供 scheduler/状态页测试隔离全局查询。 */
export function createScopedStore() {
  return {
    ...store,
    listMonitorRows: () => store.listMonitorRows().filter((row) => isOwnName(row.name)),
    listEnabledMonitorRows: () =>
      store.listEnabledMonitorRows().filter((row) => isOwnName(row.name)),
    listStatusPageRows: () => store.listStatusPageRows().filter((row) => isOwnName(row.name)),
  };
}

/** 非回环私网 IPv4（探测成功用例必须用它，避免把 127/8 当允许目标）。 */
export function getPrivateIpv4() {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address;
    }
  }
  return '';
}

export function makeRequest({ body, method = 'POST', headers = {} } = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = method;
  req.headers = { 'content-type': 'application/json', ...headers };
  return req;
}

export function makeResponse() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers = {}) {
      this.status = status;
      this.headers = {};
      for (const [name, value] of Object.entries(headers)) {
        this.headers[String(name).toLowerCase()] = value;
      }
    },
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value;
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        this.body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      }
    },
    json() {
      return this.body ? JSON.parse(this.body) : null;
    },
  };
}

export function createHandlerWorld() {
  const audits = [];
  const handlers = createMonitorHandlers({
    sendJson(res, status, data, headers = {}) {
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        ...headers,
      });
      res.end(JSON.stringify(data));
    },
    readJson,
    audit(req, action, info) {
      audits.push({ action, info });
    },
  });
  async function call(name, { body, params = [], method = 'POST', headers } = {}) {
    const response = makeResponse();
    try {
      await handlers[name](makeRequest({ body, method, headers }), response, {
        params,
        query: new URLSearchParams(),
      });
    } catch (err) {
      if (typeof err?.status !== 'number') throw err;
      response.writeHead(err.status, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: { message: err.message, ...(err.extra || {}) } }));
    }
    return response;
  }
  return { handlers, audits, call };
}

export async function startHttpServer(handler, host) {
  const http = await import('node:http');
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host || '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    port,
    url: `http://${host || '127.0.0.1'}:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export async function waitFor(check, { timeoutMs = 5000, intervalMs = 25 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return null;
}

/** 只清理本进程前缀的监控/心跳/渠道/发送记录/事件状态；状态页设置由状态页测试显式重置。 */
export function cleanupWorld() {
  const like = `${PROCESS_PREFIX}%`;
  db.prepare(
    'DELETE FROM service_heartbeats WHERE monitor_id IN (SELECT id FROM service_monitors WHERE name LIKE ?)',
  ).run(like);
  db.prepare('DELETE FROM service_monitors WHERE name LIKE ?').run(like);
  db.prepare('DELETE FROM notification_deliveries WHERE object_name LIKE ?').run(like);
  db.prepare('DELETE FROM notification_event_state WHERE object_name LIKE ?').run(like);
  db.prepare('DELETE FROM notification_channels WHERE name LIKE ?').run(like);
}

/** 状态页设置是全局 settings；仅状态页测试在结束时重置。 */
export function resetStatusPageSettings() {
  for (const key of Object.values(STATUS_PAGE_KEYS)) deleteSetting(key);
}
