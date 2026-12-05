/*
 * B4 测试底座：临时 3.0 库 + initDb + buildApp + 管理员会话 + 注入 seam。
 * 所有目录在 /tmp 下并在 close 时删除；不读写仓库 data/ 或生产 secret.key。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDb } from '../../src/platform/db.js';
import { generateSecretKey } from '../../src/platform/crypto.js';
import { buildApp } from '../../src/composition/fastify-app.js';
import { AGENT_VERSION } from '../../src/shared/agent-version.js';

export function makeTempDir(prefix = 'subdeck-b4-') {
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

export function requestWith(app, cookie) {
  return (method, url, { body, headers = {}, contentType } = {}) =>
    app.inject({
      method,
      url,
      headers: {
        ...(body !== undefined ? { 'content-type': contentType || 'application/json' } : {}),
        ...(cookie ? { cookie } : {}),
        ...headers,
      },
      payload: body === undefined ? undefined : JSON.stringify(body),
    });
}

/**
 * @param {object} [options]
 * @param {boolean} [options.withSecretKey] 生成临时 secret.key（默认 true）
 * @param {string[]} [options.agentAssetRoots] 采集器产物根（默认空）
 * @param {object} [options.b4VmConfig] 注入 VM 配置（默认 disabled）
 * @param {Function} [options.b4Clock] 可注入时钟
 * @param {boolean} [options.withoutAdmin] 不初始化管理员（测试 401）
 */
export async function createB4App(options = {}) {
  const {
    withSecretKey = true,
    withoutAdmin = false,
    agentAssetRoots = [],
    b4VmConfig = { enabled: false, reason: 'disabled', latencyOffsetSeconds: 10 },
    b4Clock = Date.now,
    ...appOptions
  } = options;
  const dir = makeTempDir();
  let key = null;
  if (withSecretKey) key = generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  const app = await buildApp({
    db,
    dataDir: dir,
    b4AgentAssetRoots: agentAssetRoots,
    b4VmConfig,
    b4Clock,
    ...appOptions,
  });
  let cookie = '';
  if (!withoutAdmin) ({ cookie } = await setupAdmin(app));
  return {
    app,
    db,
    dir,
    key,
    cookie,
    request: requestWith(app, cookie),
    agentVersion: AGENT_VERSION,
    async listen() {
      const address = await app.listen({ port: 0, host: '127.0.0.1' });
      return address.replace(/\/+$/, '');
    },
  };
}

export async function closeB4(context) {
  try {
    await context?.app?.close();
  } finally {
    try {
      context?.db?.close();
    } finally {
      if (context?.dir) fs.rmSync(context.dir, { recursive: true, force: true });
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

/** 递归扫描禁止字段；返回命中路径。 */
export function findForbiddenKeys(value, keys, trail = [], hits = []) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => findForbiddenKeys(item, keys, [...trail, index], hits));
    return hits;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (keys.includes(key)) hits.push([...trail, key].join('.'));
      findForbiddenKeys(child, keys, [...trail, key], hits);
    }
  }
  return hits;
}
