/*
 * PAT 测试公共夹具：临时 DATA_DIR + initDb + buildApp，管理员 Cookie 会话与
 * 运行时生成的令牌（不硬编码完整令牌）。所有测试结束删除临时目录。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../../src/composition/fastify-app.js';
import { initDb } from '../../src/platform/db.js';
import { generateSecretKey } from '../../src/platform/crypto.js';
import { resetPatDeniedAuditThrottle } from '../../src/http/fastify/pat-audit.js';

export const BASE_CLOCK = 1_700_000_000_000;

export function createClock(start = BASE_CLOCK) {
  let value = start;
  return {
    now: () => value,
    advance: (ms) => {
      value += ms;
    },
    set: (next) => {
      value = next;
    },
  };
}

async function setupAdmin(app) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username: 'admin', password: 'secret123' }),
  });
  return String(response.headers['set-cookie'] || '').split(';')[0];
}

let seq = 0;

/** buildApp 选项：S-09 需要注入 fetch/spawn 出口，默认不改变其他用例行为。 */
function appOptionsOf(result, dataDir, clock, accessLogs, internalErrors, options) {
  return {
    db: result.db,
    dataDir,
    patClock: clock.now,
    rateLimitNow: clock.now,
    accessLogSink: (record) => accessLogs.push(record),
    internalErrorSink: (record) => internalErrors.push(record),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.substoreBaseUrl ? { substoreBaseUrl: options.substoreBaseUrl } : {}),
    ...(options.b5bSpawnImpl ? { b5bSpawnImpl: options.b5bSpawnImpl } : {}),
    ...(options.backupAutoDeps ? { backupAutoDeps: options.backupAutoDeps } : {}),
  };
}

export async function createPatContext(t, options = {}) {
  // 拒绝审计节流是进程内状态；每个测试实例独立，避免令牌 id 复用导致跨用例误节流。
  resetPatDeniedAuditThrottle();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-pat-'));
  // 聚合访问密钥/MCP 上游配置等密文路径需要 secret.key；测试用临时随机 key，不触碰仓库/生产。
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const result = initDb({ dataDir });
  const clock = options.clock || createClock();
  const accessLogs = [];
  const internalErrors = [];
  const build = async () => {
    const instance = await buildApp(
      appOptionsOf(result, dataDir, clock, accessLogs, internalErrors, options),
    );
    await instance.ready();
    return instance;
  };
  const app = await build();
  const cookie = await setupAdmin(app);
  const ctx = {
    app,
    db: result.db,
    dataDir,
    clock,
    cookie,
    accessLogs,
    internalErrors,
    inject: (method, url, extra = {}) => inject(ctx.app, method, url, extra),
    request: (method, url, extra = {}) => request(ctx.app, method, url, { cookie, ...extra }),
    async restart() {
      await ctx.app.close();
      ctx.app = await build();
    },
    async createPat(overrides = {}) {
      seq += 1;
      const payload = { name: `pat-${seq}`, ...overrides };
      const response = await request(ctx.app, 'POST', '/api/v1/settings/access-tokens', {
        cookie,
        body: payload,
      });
      return response;
    },
    async createToken(overrides = {}) {
      const response = await ctx.createPat(overrides);
      if (response.statusCode !== 201) throw new Error(`创建 PAT 失败：${response.body}`);
      return JSON.parse(response.body).data;
    },
  };
  t.after(async () => {
    await ctx.app.close();
    result.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return ctx;
}

async function inject(app, method, url, extra = {}) {
  const headers = { ...(extra.headers || {}) };
  if (extra.body !== undefined && headers['content-type'] === undefined) {
    headers['content-type'] = 'application/json';
  }
  return app.inject({
    method,
    url,
    headers,
    remoteAddress: extra.remoteAddress || '203.0.113.10',
    payload: extra.body === undefined ? undefined : JSON.stringify(extra.body),
  });
}

async function request(app, method, url, extra = {}) {
  const headers = { ...(extra.headers || {}) };
  if (extra.cookie) headers.cookie = extra.cookie;
  if (extra.token) headers.authorization = `Bearer ${extra.token}`;
  return inject(app, method, url, { ...extra, headers });
}

export function patAuth(token) {
  return { authorization: `Bearer ${token}` };
}

export function auditRows(db, action) {
  return db
    .prepare(
      'SELECT action, target_type, target_id, target_name, detail, username FROM audit_logs WHERE action = ? ORDER BY id',
    )
    .all(action)
    .map((row) => ({ ...row, detail: JSON.parse(row.detail) }));
}
