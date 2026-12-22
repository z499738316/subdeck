/*
 * B5a 测试底座：临时 3.0 库 + secret.key + buildApp + 管理员会话 + 聚合/资源/密钥种子。
 * 所有目录在 /tmp 下，close 时删除；不读写仓库 data/ 或生产 secret.key。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDb } from '../../src/platform/db.js';
import { createHmac } from 'node:crypto';
import { encryptCiphertext, generateSecretKey } from '../../src/platform/crypto.js';
import { normalizeAiModelType } from '../../src/shared/ai/protocol/catalog-model-info.js';
import { buildApp } from '../../src/composition/fastify-app.js';
import type { BuiltApp } from '../../src/composition/fastify-app.js';
import type { PlatformDatabase } from '../../src/types/db.js';

type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: unknown;
  remoteAddress?: string;
};

type RawInjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string | string[]>;
  payload?: string;
};

type InjectCall = {
  (options: InjectOptions): Promise<HttpResult>;
  (options: RawInjectOptions): Promise<HttpResult>;
};

type HttpResult = {
  statusCode: number;
  payload: string;
  body: string;
  rawPayload: Buffer;
  headers: Record<string, string>;
  json(): ReturnType<typeof JSON.parse>;
};

type TestApp = Omit<BuiltApp, 'listen'> & {
  inject: InjectCall;
  listen(options: unknown): Promise<string>;
};

type SetupInjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};

type SetupApp = {
  services?: unknown;
  inject?: (options: SetupInjectOptions) => Promise<{ statusCode: number; payload: string }>;
};

type SeedAppEnv = {
  app: TestApp;
  db: PlatformDatabase;
  dir: string;
  key: Buffer | null;
};

type CreateB5aOptions = {
  withSecretKey?: boolean;
  withAdmin?: boolean;
  seed?: ((env: SeedAppEnv) => unknown) | null;
  fetchImpl?: typeof fetch;
  [key: string]: unknown;
};

type B5aContext = {
  app: TestApp;
  db: PlatformDatabase;
  dir: string;
  key: Buffer | null;
  cookie: string;
  listen(): Promise<string>;
};

type CloseableB5a = {
  app?: { close?: () => Promise<unknown> } | null;
  db?: { close?: () => unknown } | null;
  dir?: string | null;
};

type SeedAiResourceOptions = {
  slug?: string;
  name?: string;
  model?: string;
  mappings?: string[];
  type?: string;
  protocol?: string;
  baseUrl?: string;
  enabled?: boolean;
  typeConfig?: Record<string, unknown>;
  pricing?: unknown;
  models?: unknown;
  endpoints?: unknown;
  [key: string]: unknown;
};

type SeedUpstreamKeyOptions = {
  key?: string;
  name?: string;
  enabled?: boolean;
  sort?: number;
  cooldownUntil?: string | null;
  [key: string]: unknown;
};

type SeedAiAggregateOptions = {
  slug?: string;
  name?: string;
  targets?: unknown[];
  mode?: string;
  token?: string;
  enabled?: boolean;
  expiresAt?: string | null;
  budget?: unknown;
  [key: string]: unknown;
};

type ResourceModelsRow = {
  ai_models: string | null;
  ai_model: string | null;
  ai_model_type: string | null;
};

/**
 * 目标缺 mapping 时的夹具回退：定位 resourceId + model(+type) 的唯一模型行，
 * 取行 mappings[0]；行缺 mappings 回退行 model；定位不到行回退 target.model。
 */
function defaultMappingFor(db: PlatformDatabase, target: Record<string, unknown>): string {
  const model = typeof target.model === 'string' ? target.model.trim() : '';
  const resourceId = Number(target.resourceId);
  if (!model || !Number.isInteger(resourceId) || resourceId <= 0) return model;
  const row = db
    .prepare(
      "SELECT ai_models, ai_model, ai_model_type FROM resources WHERE id = ? AND kind = 'ai_model'",
    )
    .get(resourceId) as ResourceModelsRow | undefined;
  if (!row) return model;
  let parsed: unknown = null;
  if (row.ai_models) {
    try {
      parsed = JSON.parse(row.ai_models);
    } catch {
      parsed = null;
    }
  }
  const list =
    Array.isArray(parsed) && parsed.length ? parsed : row.ai_model ? [{ model: row.ai_model }] : [];
  const type = normalizeAiModelType(target.type || row.ai_model_type || 'chat');
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const source = raw as Record<string, unknown>;
    const rowModel = typeof source.model === 'string' ? source.model.trim() : '';
    const upstream = typeof source.upstream === 'string' ? source.upstream.trim() : '';
    if ((upstream || rowModel) !== model) continue;
    if (normalizeAiModelType(source.type || row.ai_model_type || 'chat') !== type) continue;
    const mappings = Array.isArray(source.mappings)
      ? source.mappings.filter(
          (item): item is string => typeof item === 'string' && item.trim() !== '',
        )
      : [];
    return mappings.length ? mappings[0] : rowModel;
  }
  return model;
}

type AccessLogRow = {
  id: number;
  created_at: string;
  kind: string;
  target_type: string;
  target_id: number | null;
  target_name: string;
  slug: string;
  variant: string;
  method: string;
  path: string;
  status: number;
  bytes: number;
  duration_ms: number;
  ip: string;
  user_agent: string;
  model: string;
  upstream_model: string;
  input_tokens: number;
  output_tokens: number;
  is_stream: number;
  first_byte_ms: number;
  detail: string;
  request_id: string;
  [key: string]: unknown;
};

type AccessLogFilter = {
  slug?: string;
  /** 查库前回调（进程内有界队列时传 flush）；默认不调用。 */
  flush?: () => void;
};

type LoopbackFetch = {
  fetchImpl: typeof fetch;
  calls: string[];
};

const SEED_KEYS = new WeakMap<object, Buffer>();

export function registerSeedSecretKey(db: object, key: Buffer | null | undefined): void {
  if (db && key) SEED_KEYS.set(db, key);
}

function seedMigratedAccessKey(
  db: PlatformDatabase,
  key: Buffer,
  aggregateId: number,
  token: string,
) {
  if (!token) return;
  const digest = createHmac('sha256', key).update(token).digest('hex');
  const hint = token.length <= 8 ? '****' : `****${token.slice(-4)}`;
  db.prepare(
    `INSERT INTO aggregate_access_keys
      (aggregate_id, name, remark, key_cipher, key_hint, key_digest, enabled, is_legacy,
       last_used_at, request_count, quota_enabled, quota_rpm, quota_tpm, quota_concurrency,
       created_at, updated_at)
     VALUES (?, '默认密钥', '', ?, ?, ?, 1, 1, NULL, 0, 0, NULL, NULL, NULL, ?, ?)`,
  ).run(
    aggregateId,
    encryptCiphertext(key, token),
    hint,
    digest,
    new Date().toISOString(),
    new Date().toISOString(),
  );
}

export function makeTempDir(prefix = 'subdeck-b5a-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

export function sessionCookie(response: {
  statusCode?: number;
  payload?: string;
  headers?: Record<string, string | string[] | undefined> | null;
}): string {
  const raw = response.headers?.['set-cookie'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return String(value || '').split(';')[0];
}

export async function setupAdmin(
  app: SetupApp,
  {
    username = 'admin',
    password = 'admin-pass-123',
  }: { username?: string; password?: string } = {},
): Promise<{ cookie: string; username: string; password: string }> {
  const inject = app.inject?.bind(app);
  if (!inject) throw new Error('setupAdmin 需要 app.inject');
  const res = await inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username, password }),
  });
  if (res.statusCode !== 201) throw new Error(`setup 失败：${res.statusCode} ${res.payload}`);
  return { cookie: sessionCookie(res), username, password };
}

export function seedAiResource(
  db: PlatformDatabase,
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
  }: SeedAiResourceOptions = {},
): number {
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
  db: PlatformDatabase,
  secretKey: Buffer,
  resourceId: number | string,
  {
    key = 'sk-test',
    name = 'k1',
    enabled = true,
    sort = 0,
    cooldownUntil = null,
  }: SeedUpstreamKeyOptions = {},
): number {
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
  db: PlatformDatabase,
  {
    slug,
    name = 'AI 聚合',
    targets = [],
    mode = 'primary_backup',
    token = 'tok-test',
    enabled = true,
    expiresAt = null,
    budget = null,
  }: SeedAiAggregateOptions = {},
): number {
  const now = new Date().toISOString();
  // 方案 B：目标必含对外名 mapping；未显式给 mapping 的目标按资源行回退解析
  // （行 mappings[0]，行缺 mappings 回退行 model），与读取路径同口径；定位不到
  // 行时回退 target.model，保持夹具默认即有效目标。
  const withMapping = targets.map((target) => {
    if (!target || typeof target !== 'object') return target;
    const source = target as Record<string, unknown>;
    if (source.mapping !== undefined) return target;
    return { ...source, mapping: defaultMappingFor(db, source) };
  });
  const config = { mode, targets: withMapping, ...(budget ? { budget } : {}) };
  if (slug === undefined) throw new Error('seedAiAggregate 需要 slug');
  const key = SEED_KEYS.get(db as object);
  const migrated = token ? (key ? 1 : 0) : 1;
  const legacyToken = token && !key ? token : null;
  const result = db
    .prepare(
      `INSERT INTO aggregates
        (slug,name,kind,collection,config,access_token,access_keys_migrated,enabled,hidden,revision,expires_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      slug,
      name,
      'ai',
      '',
      JSON.stringify(config),
      legacyToken,
      migrated,
      enabled ? 1 : 0,
      0,
      1,
      expiresAt,
      now,
      now,
    );
  const aggregateId = Number(result.lastInsertRowid);
  if (token && key) seedMigratedAccessKey(db, key, aggregateId, token);
  return aggregateId;
}

export async function createB5aApp(options: CreateB5aOptions = {}): Promise<B5aContext> {
  const {
    withSecretKey = true,
    withAdmin = false,
    seed = null,
    fetchImpl = globalThis.fetch,
    ...appOptions
  } = options;
  const dir = makeTempDir();
  const context: CloseableB5a = { dir };
  try {
    let key = null;
    if (withSecretKey) key = generateSecretKey(path.join(dir, 'secret.key'));
    const { db } = initDb({ dataDir: dir });
    context.db = db;
    // 边界：buildApp 的公开类型只声明结构 seam，运行期返回真实 Fastify 实例。
    const app = (await buildApp({
      db,
      dataDir: dir,
      fetchImpl,
      ...appOptions,
    })) as TestApp;
    context.app = app;
    registerSeedSecretKey(db, key);
    const env = { app, db, dir, key };
    if (seed) await seed(env);
    let cookie = '';
    if (withAdmin) ({ cookie } = await setupAdmin(app));
    return {
      ...env,
      cookie,
      async listen(): Promise<string> {
        const address = await app.listen({ port: 0, host: '127.0.0.1' });
        return address.replace(/\/+$/, '');
      },
    };
  } catch (err) {
    await closeB5a(context);
    throw err;
  }
}

export async function closeB5a(context: CloseableB5a): Promise<void> {
  try {
    await context?.app?.close?.();
  } finally {
    try {
      context?.db?.close?.();
    } finally {
      if (context?.dir) fs.rmSync(context.dir, { recursive: true, force: true });
    }
  }
}

/** 只允许回环地址的 fetch 守卫：证明测试 0 真实外网。 */
export function createLoopbackFetch(handler: typeof fetch = globalThis.fetch): LoopbackFetch {
  const calls: string[] = [];
  const fetchImpl = async (url: string | URL | Request, init?: RequestInit) => {
    const parsed = new URL(String(url));
    calls.push(parsed.href);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      throw new Error(`测试禁止真实外网：${parsed.hostname}`);
    }
    return handler(url, init);
  };
  return { fetchImpl, calls };
}

export function json(response: { payload: string }): ReturnType<typeof JSON.parse> {
  return JSON.parse(response.payload);
}

export function accessLogRows(
  db: PlatformDatabase,
  { slug = '', flush }: AccessLogFilter = {},
): AccessLogRow[] {
  // 有界队列（W1-2）：查库前可显式 flush（默认不变，由调用方决定）。
  flush?.();
  if (slug) {
    // 边界：node:sqlite 行形状为 Record<string, SQLOutputValue>；access_logs 列形状由 3.0 schema 固定。
    return db
      .prepare('SELECT * FROM access_logs WHERE slug = ? ORDER BY id ASC')
      .all(slug) as AccessLogRow[];
  }
  return db.prepare('SELECT * FROM access_logs ORDER BY id ASC').all() as AccessLogRow[];
}
