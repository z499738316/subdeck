/*
 * B3c 测试底座：临时 3.0 库 + 注入 Sub-Store/fetch/DNS seam + 管理员会话。
 * 不读写仓库 data/ 或生产 secret.key；目录在 close 时删除。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDb } from '../../src/platform/db.js';
import { generateSecretKey } from '../../src/platform/crypto.js';
import { buildApp } from '../../src/composition/fastify-app.js';

export const DEFAULT_TIMING = Object.freeze({
  subscriptionProbeTimeoutMs: 100,
  bookSource: {
    requestTimeoutMs: 50,
    sourceBudgetMs: 120,
    runBudgetMs: 1500,
    retryDelayMs: 0,
    hostIntervalMs: 0,
    manualCooldownMs: 0,
    singleCooldownMs: 0,
  },
  tvbox: {
    requestTimeoutMs: 50,
    targetBudgetMs: 120,
    runBudgetMs: 1500,
    retryDelayMs: 0,
    hostIntervalMs: 0,
    channelTimeoutMs: 50,
    previewBudgetMs: 300,
  },
});

export function makeTempDir(prefix = 'subdeck-b3c-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

export function sessionCookie(response) {
  const raw = response.headers['set-cookie'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return String(value || '').split(';')[0];
}

export async function setupAdmin(app, { username = 'admin', password = 'admin-pass-123' } = {}) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username, password }),
  });
  if (res.statusCode !== 201) throw new Error(`setup 失败：${res.statusCode} ${res.payload}`);
  return { cookie: sessionCookie(res), username, password };
}

async function loadCsrf(app, cookie) {
  const me = await app.inject({
    method: 'GET',
    url: '/api/v1/auth/me',
    headers: cookie ? { cookie } : {},
  });
  try {
    const token = JSON.parse(me.payload)?.data?.csrfToken || '';
    const raw = me.headers['set-cookie'];
    const text = Array.isArray(raw) ? raw.join(';') : String(raw || '');
    const match = /(?:^|,\s*)_csrf=([^;,]+)/.exec(text);
    return { token, cookie: match ? `_csrf=${match[1]}` : '' };
  } catch {
    return { token: '', cookie: '' };
  }
}

export function requestWith(app, cookie) {
  let csrfPromise;
  const csrf = () => (csrfPromise ??= loadCsrf(app, cookie));
  return async (method, url, { body, headers = {}, contentType } = {}) => {
    const write = body !== undefined;
    const csrfState = write ? await csrf() : { token: '', cookie: '' };
    const cookieHeader = [cookie, csrfState.cookie].filter(Boolean).join('; ');
    return app.inject({
      method,
      url,
      headers: {
        ...(write ? { 'content-type': contentType || 'application/json' } : {}),
        ...(cookieHeader ? { cookie: cookieHeader } : {}),
        ...(csrfState.token ? { 'x-csrf-token': csrfState.token } : {}),
        ...headers,
      },
      payload: write ? JSON.stringify(body) : undefined,
    });
  };
}

export async function createB3cApp(options = {}) {
  const {
    withSecretKey = true,
    dataDir = undefined,
    timing = DEFAULT_TIMING,
    ...appOptions
  } = options;
  const dir = dataDir || makeTempDir();
  const owned = !dataDir;
  let key = null;
  if (withSecretKey) key = generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  const app = await buildApp({
    db,
    dataDir: dir,
    b3cTiming: timing,
    ...appOptions,
  });
  const { cookie } = await setupAdmin(app);
  return {
    app,
    db,
    dir,
    key,
    cookie,
    request: requestWith(app, cookie),
    ownsDir: owned,
    async listen() {
      const address = await app.listen({ port: 0, host: '127.0.0.1' });
      return address.replace(/\/+$/, '');
    },
  };
}

export async function closeB3c(context) {
  try {
    await context?.app?.close();
  } finally {
    try {
      context?.db?.close();
    } finally {
      if (context?.ownsDir && context?.dir) {
        fs.rmSync(context.dir, { recursive: true, force: true });
      }
    }
  }
}

export function json(response) {
  return JSON.parse(response.payload);
}

export function tableCount(db, table) {
  return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
}

export function auditRows(db, action) {
  return db.prepare('SELECT * FROM audit_logs WHERE action = ? ORDER BY id ASC').all(action);
}

export function assertNoStore(assert, response) {
  assert.equal(String(response.headers['cache-control'] || ''), 'no-store');
  assert.ok(response.headers['x-request-id']);
}

export async function waitFor(check, { timeoutMs = 3000, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error('waitFor 超时');
}
