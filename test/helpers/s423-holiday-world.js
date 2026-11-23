/* S4-23 C1：只观察 BASE 公共入口；所有网络 / DNS 默认拒绝并仅使用合成数据。 */
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

export const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s423-'), { mode: 0o700 });
const originalDataDir = process.env.DATA_DIR;
const originalScheduler = process.env.SUB_DECK_HOLIDAY_SCHEDULER;
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';

const originalFetch = globalThis.fetch;
const originalLookup = dns.lookup;
const originalDateNow = Date.now;

export const world = {
  fetchHandler: null,
  fetchCalls: [],
  dnsCalls: [],
  events: [],
  cleanups: new Set(),
};

function abortError() {
  const error = new Error('s423 synthetic abort');
  error.name = 'AbortError';
  return error;
}

globalThis.fetch = async (input, options = {}) => {
  const url = new URL(String(input));
  const call = {
    host: url.hostname,
    path: url.pathname,
    method: options.method,
    redirect: options.redirect,
    headers: { ...(options.headers || {}) },
    hasSignal: Boolean(options.signal),
  };
  world.fetchCalls.push(call);
  world.events.push({ kind: 'fetch', host: call.host, path: call.path });
  if (!world.fetchHandler) throw new Error(`s423 fail-closed fetch: ${call.host}${call.path}`);
  return world.fetchHandler(url, options, call);
};

const dnsMap = new Map();
dns.lookup = async (host) => {
  const key = String(host).toLowerCase();
  world.dnsCalls.push(key);
  if (!dnsMap.has(key) || dnsMap.get(key) === null) {
    throw new Error(`s423 fail-closed dns: ${key}`);
  }
  const addresses = Array.isArray(dnsMap.get(key)) ? dnsMap.get(key) : [dnsMap.get(key)];
  return addresses.map((address) => ({ address, family: net.isIP(address) }));
};
syncBuiltinESMExports();

export const holidays = await import('../../src/holiday-fetch.js');
export const { db, setSetting } = await import('../../src/db.js');
export const { createLogger } = await import('../../src/infra/logger.js');
export const quietLogger = createLogger({ sink() {} });

export const NOW = originalDateNow() + 60_000;
export const PUBLIC_IP = '93.184.216.34';

export function setDns(host, address = PUBLIC_IP) {
  dnsMap.set(String(host).toLowerCase(), address);
}

export function allowDefaultDns() {
  for (const host of [...holidays.HOLIDAY_PRIMARY_HOSTS, holidays.HOLIDAY_BACKUP_HOST]) {
    setDns(host);
  }
}

export function onCleanup(callback) {
  world.cleanups.add(callback);
  return callback;
}

export function setNow(value) {
  const previous = Date.now;
  Date.now = () => value;
  onCleanup(() => {
    Date.now = previous;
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

export function gatedFetch(gate, respond) {
  return async (url, options) => {
    await gate.promise;
    return respond(url, options);
  };
}

export function abortableFetch() {
  return (_url, options) =>
    new Promise((_resolve, reject) => {
      const onAbort = () => reject(abortError());
      if (options.signal.aborted) onAbort();
      else options.signal.addEventListener('abort', onAbort, { once: true });
    });
}

export function jsonResponse(value, { status = 200, headers = {} } = {}) {
  return new Response(typeof value === 'string' ? value : JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

export function redirectResponse(location, status = 302) {
  return new Response(null, { status, headers: location === null ? {} : { location } });
}

/** Response constructor forbids bodies on 304; use a cancelable synthetic body where needed. */
export function notModifiedResponse(headers = {}) {
  const response = new Response(null, { status: 304, headers });
  let cancelled = false;
  Object.defineProperty(response, 'body', {
    value: {
      cancel: async () => {
        cancelled = true;
      },
    },
  });
  return { response, wasCancelled: () => cancelled };
}

export function streamResponse(chunks, { status = 200, headers = {}, name = 'body' } = {}) {
  const observed = { reads: 0, cancels: 0, released: false };
  const reader = {
    async read() {
      observed.reads += 1;
      const value = chunks.shift();
      return value === undefined ? { done: true, value: undefined } : { done: false, value };
    },
    async cancel() {
      observed.cancels += 1;
      world.events.push({ kind: 'cancel', name });
    },
    releaseLock() {
      observed.released = true;
    },
  };
  const response = new Response(null, { status, headers });
  Object.defineProperty(response, 'body', { value: { getReader: () => reader } });
  return { response, observed };
}

export function cnDocument(year, days, papers) {
  return papers === undefined ? { year, days } : { year, days, papers };
}

export function offDay(date, name = 's423假日') {
  return { date, isOffDay: true, name };
}

export function workDay(date, name = 's423补班') {
  return { date, isOffDay: false, name };
}

export function timorDocument(entries) {
  return { code: 0, holiday: entries };
}

export function insertCache(year, overrides = {}) {
  const values = {
    source: 'holiday-cn',
    sourceYears: [year],
    holidays: [`${year}-01-01`],
    workdays: [`${year}-01-02`],
    fetchedAt: new Date(NOW - 25 * 3600_000).toISOString(),
    checkedAt: new Date(NOW - 25 * 3600_000).toISOString(),
    etag: '"s423-v1"',
    lastModified: 'Mon, 05 Jan 2026 00:00:00 GMT',
    entries: 2,
    payloadBytes: 42,
    papers: ['https://example.test/s423'],
    status: 'ok',
    warnings: [],
    ...overrides,
  };
  db.prepare(
    `INSERT INTO holiday_cache
      (year, source, source_years, holidays_json, workdays_json, fetched_at, checked_at,
       etag, last_modified, entries, payload_bytes, papers_json, status, warnings_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(year) DO UPDATE SET
       source=excluded.source, source_years=excluded.source_years,
       holidays_json=excluded.holidays_json, workdays_json=excluded.workdays_json,
       fetched_at=excluded.fetched_at, checked_at=excluded.checked_at, etag=excluded.etag,
       last_modified=excluded.last_modified, entries=excluded.entries,
       payload_bytes=excluded.payload_bytes, papers_json=excluded.papers_json,
       status=excluded.status, warnings_json=excluded.warnings_json`,
  ).run(
    year,
    values.source,
    JSON.stringify(values.sourceYears),
    JSON.stringify(values.holidays),
    JSON.stringify(values.workdays),
    values.fetchedAt,
    values.checkedAt,
    values.etag,
    values.lastModified,
    values.entries,
    values.payloadBytes,
    JSON.stringify(values.papers),
    values.status,
    JSON.stringify(values.warnings),
  );
  return values;
}

export function cacheRow(year) {
  return db.prepare('SELECT * FROM holiday_cache WHERE year = ?').get(year) || null;
}

export function stateRow(source, year) {
  return db
    .prepare('SELECT * FROM holiday_fetch_state WHERE source = ? AND year = ?')
    .get(source, year);
}

export function requestProjection() {
  return world.fetchCalls.map(
    ({ host, path: requestPath, method, redirect, headers, hasSignal }) => ({
      host,
      path: requestPath,
      method,
      redirect,
      headers,
      hasSignal,
    }),
  );
}

export async function expectHttpError(promise, status, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.status, status);
    assert.equal(error.extra?.code, code);
    return true;
  });
}

export function expectInvalidSchema(source, value, year, message) {
  assert.throws(
    () => holidays.__holidayFetchTest.validateFetchedDocument(source, JSON.stringify(value), year),
    (error) => {
      assert.equal(error.code, 'invalid_schema');
      assert.equal(error.message, message);
      return true;
    },
  );
}

export function resetWorld() {
  for (const cleanup of world.cleanups) cleanup();
  world.cleanups.clear();
  world.fetchHandler = null;
  world.fetchCalls = [];
  world.dnsCalls = [];
  world.events = [];
  dnsMap.clear();
  allowDefaultDns();
  Date.now = originalDateNow;
  holidays.stopHolidayRefreshScheduler();
  holidays.__holidayFetchTest.resetState();
  holidays.clearHolidayRemoteCache();
  setSetting(holidays.HOLIDAY_REMOTE_ENABLED_SETTING, '1');
  setSetting(holidays.HOLIDAY_REFRESH_HOURS_SETTING, '24');
  setSetting(holidays.HOLIDAY_LAST_MANUAL_SETTING, '');
}

function restoreEnvironment(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

export function restoreWorld() {
  resetWorld();
  globalThis.fetch = originalFetch;
  dns.lookup = originalLookup;
  syncBuiltinESMExports();
  Date.now = originalDateNow;
  try {
    db.close();
  } catch {
    /* the shared test database may already be closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  restoreEnvironment('DATA_DIR', originalDataDir);
  restoreEnvironment('SUB_DECK_HOLIDAY_SCHEDULER', originalScheduler);
}

test.beforeEach(resetWorld);
test.after(restoreWorld);
