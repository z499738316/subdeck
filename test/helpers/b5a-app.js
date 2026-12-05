/*
 * B5a 测试底座：临时 3.0 库 + secret.key + buildApp + 管理员会话 + 聚合/资源/密钥种子。
 * 所有目录在 /tmp 下，close 时删除；不读写仓库 data/ 或生产 secret.key。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDb } from '../../src/platform/db.js';
import { encryptCiphertext, generateSecretKey } from '../../src/platform/crypto.js';
import { buildApp } from '../../src/composition/fastify-app.js';

export function makeTempDir(prefix = 'subdeck-b5a-') {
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

export function seedAiResource(
  db,
  {
    slug,
    name = 'AI 资源',
    model = 'claude-test',
    mappings = [model],
    type = 'chat',
    protocol = 'anthropic',
    baseUrl = 'http://127.0.0.1:1',
    enabled = true,
    typeConfig = {},
    pricing = null,
    models = null,
    endpoints = null,
  } = {},
) {
  const now = new Date().toISOString();
  const modelsJson = JSON.stringify(
    models || [
      {
        model,
        mappings,
        enabled: true,
        weight: 10,
        type,
        typeConfig,
        limits: {},
        ...(pricing ? { pricing } : {}),
      },
    ],
  );
  const result = db
    .prepare(
      `INSERT INTO resources
        (slug,name,kind,enabled,revision,created_at,updated_at,ai_protocol,ai_base_url,ai_model,
         ai_models,ai_auth,ai_model_type,ai_endpoints,ai_type_config,ai_limits,ai_capabilities)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      slug || `ai-${Math.random().toString(36).slice(2, 10)}`,
      name,
      'ai_model',
      enabled ? 1 : 0,
      1,
      now,
      now,
      protocol,
      baseUrl,
      model,
      modelsJson,
      'auto',
      type,
      JSON.stringify(endpoints || []),
      JSON.stringify(typeConfig || {}),
      '{}',
      '[]',
    );
  return Number(result.lastInsertRowid);
}

export function seedUpstreamKey(
  db,
  secretKey,
  resourceId,
  { key = 'sk-test', name = 'k1', enabled = true, sort = 0, cooldownUntil = null } = {},
) {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO ai_upstream_keys
        (resource_id,name,key_cipher,key_prefix,enabled,weight,sort,created_at,cooldown_until)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      Number(resourceId),
      name,
      encryptCiphertext(secretKey, key),
      'sk-test',
      enabled ? 1 : 0,
      10,
      sort,
      now,
      cooldownUntil,
    );
  return Number(result.lastInsertRowid);
}

export function seedAiAggregate(
  db,
  {
    slug,
    name = 'AI 聚合',
    targets = [],
    mode = 'primary_backup',
    token = 'tok-test',
    enabled = true,
    expiresAt = null,
    budget = null,
  } = {},
) {
  const now = new Date().toISOString();
  const config = { mode, targets, ...(budget ? { budget } : {}) };
  const result = db
    .prepare(
      `INSERT INTO aggregates
        (slug,name,kind,collection,config,access_token,enabled,hidden,revision,expires_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      slug,
      name,
      'ai',
      '',
      JSON.stringify(config),
      token,
      enabled ? 1 : 0,
      0,
      1,
      expiresAt,
      now,
      now,
    );
  return Number(result.lastInsertRowid);
}

export async function createB5aApp(options = {}) {
  const {
    withSecretKey = true,
    withAdmin = false,
    seed = null,
    fetchImpl = globalThis.fetch,
    ...appOptions
  } = options;
  const dir = makeTempDir();
  let key = null;
  if (withSecretKey) key = generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  const app = await buildApp({
    db,
    dataDir: dir,
    fetchImpl,
    ...appOptions,
  });
  const env = { app, db, dir, key };
  if (seed) await seed(env);
  let cookie = '';
  if (withAdmin) ({ cookie } = await setupAdmin(app));
  return {
    ...env,
    cookie,
    async listen() {
      const address = await app.listen({ port: 0, host: '127.0.0.1' });
      return address.replace(/\/+$/, '');
    },
  };
}

export async function closeB5a(context) {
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

/** 只允许回环地址的 fetch 守卫：证明测试 0 真实外网。 */
export function createLoopbackFetch(handler = globalThis.fetch) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const parsed = new URL(String(url));
    calls.push(parsed.href);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      throw new Error(`测试禁止真实外网：${parsed.hostname}`);
    }
    return handler(url, init);
  };
  return { fetchImpl, calls };
}

export function json(response) {
  return JSON.parse(response.payload);
}

export function accessLogRows(db, { slug = '' } = {}) {
  if (slug) {
    return db.prepare('SELECT * FROM access_logs WHERE slug = ? ORDER BY id ASC').all(slug);
  }
  return db.prepare('SELECT * FROM access_logs ORDER BY id ASC').all();
}
