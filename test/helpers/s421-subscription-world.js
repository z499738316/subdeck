/* S4-21 C1：只经既有根入口观察；所有网络/DNS/通知均为合成 stub。 */
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s421-'), { mode: 0o700 });
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';

export const checks = await import('../../src/subscription-checks.js');
export const { db, setSetting, getSetting, setSubscriptionEnabled } =
  await import('../../src/db.js');
export const { setSubStoreApiUrl } = await import('../../src/substore.js');
export const { createLogger, errText } = await import('../../src/infra/logger.js');

export const ENGINE = 'http://s421-engine.test';
export const PUBLIC_URL = 'http://8.8.8.8/s421';
export const EMPTY_USERINFO = {
  upload: null,
  download: null,
  total: null,
  expire: null,
  userinfoPresent: false,
};
export const RUN_KEYS = [
  'runId',
  'trigger',
  'startedAt',
  'finishedAt',
  'finished',
  'total',
  'done',
  'ok',
  'failed',
  'incomplete',
  'skippedRecent',
  'items',
];
const originalFetch = globalThis.fetch;
const originalDnsLookup = dns.lookup;
const originalDateNow = Date.now;
let id = 0;

export const world = {
  subscriptions: [],
  engineHandler: null,
  engineGate: null,
  engineGateAt: 0,
  engineCalls: 0,
  probeHandler: async () => response(),
  fetchLog: [],
  dnsLog: [],
  events: [],
};

function record(kind, detail = {}) {
  world.events.push({ kind, ...detail });
}

function nextName(prefix = 'sub') {
  id += 1;
  return `s421-${prefix}-${id}`;
}

export function subscription(overrides = {}) {
  return {
    name: nextName(),
    displayName: 'S421 合成订阅',
    url: PUBLIC_URL,
    ua: '',
    noFlow: false,
    enabled: true,
    ...overrides,
  };
}

export function response({ status = 200, headers = {}, body = null } = {}) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/yaml', ...headers },
  });
}

export function observableResponse({ status = 200, headers = {}, cancel = null } = {}) {
  let read = false;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([115, 52, 50, 49]));
    },
    pull() {
      read = true;
    },
    cancel() {
      record('cancel', { status });
      if (cancel) return cancel();
      return undefined;
    },
  });
  return {
    response: response({ status, headers, body: stream }),
    wasRead: () => read,
  };
}

globalThis.fetch = async (input, options = {}) => {
  const url = String(input);
  record('fetch', { url });
  if (url.startsWith(ENGINE)) {
    world.engineCalls += 1;
    if (world.engineGate && world.engineCalls === world.engineGateAt)
      await world.engineGate.promise;
    if (world.engineHandler) return world.engineHandler(url, options);
    return new Response(JSON.stringify({ status: 'success', data: world.subscriptions }), {
      headers: { 'content-type': 'application/json' },
    });
  }
  world.fetchLog.push({ url, options });
  return world.probeHandler(url, options, world.fetchLog.length);
};

const dnsMap = new Map();
dns.lookup = async (host, options) => {
  const key = String(host).toLowerCase();
  world.dnsLog.push({ host: key, options });
  record('dns', { host: key });
  const selected = dnsMap.has(key) ? dnsMap.get(key) : '93.184.216.34';
  if (selected === 'throw')
    throw Object.assign(new Error('s421 dns failure'), { code: 'ENOTFOUND' });
  const addresses = Array.isArray(selected) ? selected : [selected];
  return addresses.map((address) => ({ address, family: net.isIP(address) }));
};

export function setDns(host, addresses) {
  dnsMap.set(String(host).toLowerCase(), addresses);
}

export function resetWorld() {
  checks.stopSubscriptionChecks();
  db.exec('DELETE FROM subscription_checks; DELETE FROM subscription_states;');
  db.exec('DELETE FROM notification_channels; DELETE FROM notification_deliveries;');
  db.exec('DELETE FROM notification_event_state;');
  for (const key of [
    'subscription_check_all_started_at',
    'subscription_check_auto_last_at',
    'subscription_check_auto',
    'subscription_check_interval_hours',
    'subscription_check_flow_threshold',
    'subscription_check_expire_days',
  ])
    setSetting(key, '');
  setSetting('subscription_check_auto', '0');
  world.subscriptions = [];
  world.engineHandler = null;
  world.engineGate = null;
  world.engineGateAt = 0;
  world.engineCalls = 0;
  world.probeHandler = async () => response();
  world.fetchLog = [];
  world.dnsLog = [];
  world.events = [];
  dnsMap.clear();
  setSubStoreApiUrl(ENGINE);
}

export function restoreWorld() {
  checks.stopSubscriptionChecks();
  globalThis.fetch = originalFetch;
  dns.lookup = originalDnsLookup;
  Date.now = originalDateNow;
  setSubStoreApiUrl('');
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
  delete process.env.SUB_DECK_HOLIDAY_SCHEDULER;
}

export function withDateNow(now, run) {
  Date.now = () => now;
  return Promise.resolve()
    .then(run)
    .finally(() => {
      Date.now = originalDateNow;
    });
}

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

export async function flush(turns = 8) {
  for (let index = 0; index < turns; index += 1) await Promise.resolve();
}

export async function waitFor(predicate, message = 'S421 条件未满足') {
  for (let index = 0; index < 500; index += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error(message);
}

export async function waitRun(runId) {
  await waitFor(() => {
    try {
      return checks.getRun(runId).finished;
    } catch (error) {
      if (error.status === 404) return false;
      throw error;
    }
  }, 'S421 批次未完成');
  return checks.getRun(runId);
}

export async function expectHttp(promise, status, message, extraKeys = null) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.status, status);
    if (message) assert.equal(error.message, message);
    if (extraKeys) assert.deepEqual(Object.keys(error.extra), extraKeys);
    return true;
  });
}

export function insertCheck(overrides = {}) {
  const at = overrides.checkedAt || new Date().toISOString();
  const row = {
    name: nextName('history'),
    displayName: 'S421 历史',
    trigger: 'manual',
    status: 'ok',
    httpStatus: 200,
    ttfbMs: 1,
    errorKind: '',
    errorCode: '',
    host: '8.8.8.8',
    contentType: 'application/yaml',
    userinfo: EMPTY_USERINFO,
    noFlow: false,
    signature: '',
    ...overrides,
  };
  const result = db
    .prepare(
      `INSERT INTO subscription_checks
    (subscription_name, display_name, trigger, status, http_status, ttfb_ms,
     error_kind, error_code, host, content_type, upload, download, total, expire,
     userinfo_present, no_flow, config_signature, checked_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.name,
      row.displayName,
      row.trigger,
      row.status,
      row.httpStatus,
      row.ttfbMs,
      row.errorKind,
      row.errorCode,
      row.host,
      row.contentType,
      row.userinfo.upload,
      row.userinfo.download,
      row.userinfo.total,
      row.userinfo.expire,
      row.userinfo.userinfoPresent ? 1 : 0,
      row.noFlow ? 1 : 0,
      row.signature,
      at,
      at,
    );
  return Number(result.lastInsertRowid);
}

export function rowCount(name) {
  return db
    .prepare('SELECT COUNT(*) AS count FROM subscription_checks WHERE subscription_name = ?')
    .get(name).count;
}

export function captureLogger() {
  const lines = [];
  return { lines, logger: createLogger({ sink: (line) => lines.push(line) }) };
}
