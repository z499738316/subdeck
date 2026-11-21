/*
 * S4-19 C1 共享测试工具：只经 base 公共入口观察行为（src/family.js、
 * src/resource-import.js、src/resource-sync.js、src/db.js、src/notifications.js）。
 * 全部本机 stub（globalThis.fetch + node:dns/promises 的 lookup）、临时 DATA_DIR、
 * 合成数据，零真实外呼；期望值内联为安全投影，C2 搬移后同一份文件必须零改动通过。
 * auth 两个套件不经本 helper（需控制 src/auth.js 的首次 import 时机与 COOKIE_DOMAIN）。
 */
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const previousEnv = {
  DATA_DIR: process.env.DATA_DIR,
  SUB_DECK_HOLIDAY_SCHEDULER: process.env.SUB_DECK_HOLIDAY_SCHEDULER,
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
};

export const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s419-'), { mode: 0o700 });
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';
process.env.ADMIN_PASSWORD = '';

export const fam = await import('../../src/family.js');
export const resourceImport = await import('../../src/resource-import.js');
export const resourceSync = await import('../../src/resource-sync.js');
export const {
  db,
  insertResource,
  findResourceById,
  updateResource,
  deleteResource,
  setSetting,
  applyResourceSync,
} = await import('../../src/db.js');
export const { HttpError } = await import('../../src/errors.js');
export const { createLogger } = await import('../../src/infra/logger.js');
export const { createChannel, listDeliveries, waitForNotificationsIdle } =
  await import('../../src/notifications.js');

/* 通知 webhook 的合成目标：fetch stub 只在本机拦截，绝不真实外呼。 */
export const SYNTHETIC_WEBHOOK_URL = 'http://127.0.0.1:18081/s419-hook';

const originalFetch = globalThis.fetch;
const originalDnsLookup = dns.lookup;

/* fetch stub：记录每次 url/options；webhook 目标固定回 200 并捕获请求体。 */
export const fetchStub = {
  log: [],
  webhookBodies: [],
  handler: async () => textResponse('ok'),
  clearLog() {
    fetchStub.log = [];
    fetchStub.webhookBodies = [];
  },
  reset() {
    fetchStub.clearLog();
    fetchStub.handler = async () => textResponse('ok');
  },
};

globalThis.fetch = async (input, options = {}) => {
  const url = String(input);
  fetchStub.log.push({ url, options });
  if (url === SYNTHETIC_WEBHOOK_URL) {
    fetchStub.webhookBodies.push(String(options.body ?? ''));
    return new Response('{"ok":true}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  return fetchStub.handler(url, options, fetchStub.log.length);
};

/* dns stub：默认公网解析；字面量 IP 原样返回；测试可按 host 覆盖（地址数组 / 'throw'）。 */
const dnsMap = new Map();
export const dnsStub = {
  set(host, value) {
    dnsMap.set(String(host).toLowerCase(), value);
  },
  clear() {
    dnsMap.clear();
  },
};

dns.lookup = async (host) => {
  const key = String(host).toLowerCase();
  const override = dnsMap.get(key);
  if (override === 'throw') {
    const err = new Error(`getaddrinfo ENOTFOUND ${key}`);
    err.code = 'ENOTFOUND';
    throw err;
  }
  if (override) return override;
  const family = net.isIP(key);
  if (family > 0) return [{ address: key, family }];
  return [{ address: '93.184.216.34', family: 4 }];
};

/* 登记合成秘密：断言只做布尔判断，秘密值不进断言失败消息。 */
const secrets = new Set();

export function secret(label) {
  const value = `s419-secret-${label}`;
  secrets.add(value);
  return value;
}

export function registerSecret(value) {
  if (typeof value === 'string' && value) secrets.add(value);
}

export function assertNoSecrets(text, caseId) {
  for (const value of secrets) {
    assert.equal(String(text).includes(value), false, `${caseId}: 输出不应包含登记的合成秘密`);
  }
}

/* 每例前的世界复位：清库表、还原 family 设置与模块内状态、还原 stub。 */
export function resetWorld() {
  db.exec('DELETE FROM family_services');
  db.exec('DELETE FROM family_service_checks');
  db.exec('DELETE FROM resources');
  db.exec('DELETE FROM notification_channels');
  db.exec('DELETE FROM notification_deliveries');
  db.exec('DELETE FROM notification_event_state');
  db.exec("DELETE FROM settings WHERE key LIKE 'family\\_%' ESCAPE '\\'");
  fam.stopFamilyChecks();
  fam.resetFamilyCheckAllLimitForTest();
  resourceSync.stopResourceSync();
  dnsStub.clear();
  fetchStub.reset();
}

export function teardownWorld() {
  globalThis.fetch = originalFetch;
  dns.lookup = originalDnsLookup;
  fam.stopFamilyChecks();
  resourceSync.stopResourceSync();
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

export function textResponse(body = 'ok', { status = 200, headers = {} } = {}) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', ...headers },
  });
}

export function redirectResponse(location, { status = 302 } = {}) {
  return new Response(null, { status, headers: { location } });
}

/* 探测截断用流式响应：按需生产 totalBytes，记录已投递字节数与是否被取消。 */
export function trackingBodyResponse(totalBytes, chunkBytes = 16 * 1024) {
  const state = { delivered: 0, cancelled: false, closed: false };
  const stream = new ReadableStream({
    pull(controller) {
      const size = Math.min(chunkBytes, totalBytes - state.delivered);
      if (size <= 0) {
        state.closed = true;
        controller.close();
        return;
      }
      controller.enqueue(new Uint8Array(size));
      state.delivered += size;
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { response: new Response(stream, { status: 200 }), state };
}

/* 延迟门：测试控制 fetch 何时放行，用于单飞 / CAS 的 in-flight 窗口。 */
export function deferred() {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/* 合成家庭服务：默认公网域名，probe 走 dns stub；私网用例显式传 allowPrivate。 */
let familyCounter = 0;

export async function createFamilySvc(overrides = {}) {
  familyCounter += 1;
  return fam.createFamilyService({
    name: `S419 服务 ${familyCounter}`,
    group: 'S419 测试组',
    url: `https://s419-fam-${familyCounter}.example.test/path`,
    intervalSeconds: 300,
    enabled: true,
    allowPrivate: false,
    ...overrides,
  });
}
