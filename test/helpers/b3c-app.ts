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
import type { BuiltApp } from '../../src/composition/fastify-app.js';
import type { PlatformDatabase } from '../../src/types/db.js';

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

type CsrfState = {
  token: string;
  cookie: string;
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

type RequestingApp = {
  services?: unknown;
  inject: InjectCall;
};

type AdminOptions = {
  username?: string;
  password?: string;
};

type CreateB3cOptions = {
  withSecretKey?: boolean;
  dataDir?: string;
  timing?: Record<string, unknown>;
  [key: string]: unknown;
};

type B3cContext = {
  app: TestApp;
  db: PlatformDatabase;
  dir: string;
  key: Buffer | null;
  cookie: string;
  request: Request;
  ownsDir: boolean;
  listen(): Promise<string>;
};

type CloseableB3c = {
  app?: { close?: () => Promise<unknown> } | null;
  db?: { close?: () => unknown } | null;
  dir?: string | null;
  ownsDir?: boolean | null;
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

type WaitOptions = {
  timeoutMs?: number;
  intervalMs?: number;
};

export function makeTempDir(prefix = 'subdeck-b3c-'): string {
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

async function loadCsrf(app: RequestingApp, cookie: string): Promise<CsrfState> {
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

export function requestWith(app: RequestingApp, cookie: string): Request {
  let csrfPromise: Promise<CsrfState> | undefined;
  const csrf = () => (csrfPromise ??= loadCsrf(app, cookie));
  return async (method, url, { body, headers = {}, contentType }: RequestOptions = {}) => {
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

export async function createB3cApp(options: CreateB3cOptions = {}): Promise<B3cContext> {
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
  // 边界：buildApp 的公开类型只声明结构 seam，运行期返回真实 Fastify 实例。
  const app = (await buildApp({
    db,
    dataDir: dir,
    b3cTiming: timing,
    ...appOptions,
  })) as TestApp;
  const { cookie } = await setupAdmin(app);
  return {
    app,
    db,
    dir,
    key,
    cookie,
    request: requestWith(app, cookie),
    ownsDir: owned,
    async listen(): Promise<string> {
      const address = await app.listen({ port: 0, host: '127.0.0.1' });
      return address.replace(/\/+$/, '');
    },
  };
}

export async function closeB3c(context: CloseableB3c): Promise<void> {
  try {
    await context?.app?.close?.();
  } finally {
    try {
      context?.db?.close?.();
    } finally {
      if (context?.ownsDir && context?.dir) {
        fs.rmSync(context.dir, { recursive: true, force: true });
      }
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

export async function waitFor<T>(
  check: () => T | Promise<T>,
  { timeoutMs = 3000, intervalMs = 10 }: WaitOptions = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error('waitFor 超时');
}
