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
  headers: Record<string, string>;
  json(): ReturnType<typeof JSON.parse>;
};

type TestApp = Omit<BuiltApp, 'listen'> & {
  inject: InjectCall;
  listen(options: unknown): Promise<string>;
};

type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  contentType?: string;
};

type Request = (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;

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

type RequestingApp = {
  services?: unknown;
  inject?: InjectCall;
};

type AdminOptions = {
  username?: string;
  password?: string;
};

type CreateB4Options = {
  withSecretKey?: boolean;
  withoutAdmin?: boolean;
  agentAssetRoots?: string[];
  b4VmConfig?: object;
  b4Clock?: () => number;
  [key: string]: unknown;
};

type B4Context = {
  app: TestApp;
  db: PlatformDatabase;
  dir: string;
  key: Buffer | null;
  cookie: string;
  request: Request;
  agentVersion: string;
  listen(): Promise<string>;
};

type CloseableB4 = {
  app?: { close?: () => Promise<unknown> } | null;
  db?: { close?: () => unknown } | null;
  dir?: string | null;
};

type AuditRow = {
  id: number;
  action: string;
  target_type: string;
  target_id: number | null;
  target_name: string;
  username: string | null;
  request_id: string | null;
  detail: string;
  [key: string]: unknown;
};

type HeaderResponse = {
  headers: Record<string, string | string[] | undefined>;
};

type AssertLike = {
  equal(actual: unknown, expected: unknown, message?: string | Error): void;
  ok(value: unknown, message?: string | Error): unknown;
};

export function makeTempDir(prefix = 'subdeck-b4-'): string {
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
  { username = 'admin', password = 'admin-pass-123' }: AdminOptions = {},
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

export function requestWith(app: RequestingApp, cookie: string): Request {
  const inject = app.inject?.bind(app);
  if (!inject) throw new Error('requestWith 需要 app.inject');
  return (method, url, { body, headers = {}, contentType }: RequestOptions = {}) =>
    inject({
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

/** 创建 B4 独立实例：默认生成临时 secret.key 与管理员会话。 */
export async function createB4App(options: CreateB4Options = {}): Promise<B4Context> {
  const {
    withSecretKey = true,
    withoutAdmin = false,
    agentAssetRoots = [],
    b4VmConfig = { enabled: false, reason: 'disabled', latencyOffsetSeconds: 10 },
    b4Clock = Date.now,
    ...appOptions
  } = options;
  const dir = makeTempDir();
  let db: PlatformDatabase | null = null;
  let app: TestApp | null = null;
  try {
    let key = null;
    if (withSecretKey) key = generateSecretKey(path.join(dir, 'secret.key'));
    const created = initDb({ dataDir: dir });
    db = created.db;
    // 边界：buildApp 的公开类型只声明结构 seam，运行期返回真实 Fastify 实例。
    app = (await buildApp({
      db,
      dataDir: dir,
      b4AgentAssetRoots: agentAssetRoots,
      b4VmConfig,
      b4Clock,
      ...appOptions,
    })) as TestApp;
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
      async listen(): Promise<string> {
        const address = await app!.listen({ port: 0, host: '127.0.0.1' });
        return address.replace(/\/+$/, '');
      },
    };
  } catch (err) {
    try {
      await app?.close?.();
    } catch {
      /* 清理错误不掩盖原始异常 */
    }
    try {
      db?.close?.();
    } catch {
      /* 清理错误不掩盖原始异常 */
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 清理错误不掩盖原始异常 */
    }
    throw err;
  }
}

export async function closeB4(context: CloseableB4): Promise<void> {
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

export function json(response: { payload: string }): ReturnType<typeof JSON.parse> {
  return JSON.parse(response.payload);
}

export function tableCount(db: PlatformDatabase, table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
  if (row === undefined) throw new Error(`tableCount(${table}) 查询无结果`);
  return Number(row.n);
}

export function auditRows(db: PlatformDatabase, action: string): AuditRow[] {
  // 边界：node:sqlite 行形状为 Record<string, SQLOutputValue>；审计表列形状由 3.0 schema 固定。
  return db
    .prepare('SELECT * FROM audit_logs WHERE action = ? ORDER BY id ASC')
    .all(action) as AuditRow[];
}

export function assertNoStore(assert: AssertLike, response: HeaderResponse): void {
  assert.equal(String(response.headers['cache-control'] || ''), 'no-store');
  assert.ok(response.headers['x-request-id']);
}

/** 递归扫描禁止字段；返回命中路径。 */
export function findForbiddenKeys(
  value: unknown,
  keys: readonly string[],
  trail: Array<string | number> = [],
  hits: string[] = [],
): string[] {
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
