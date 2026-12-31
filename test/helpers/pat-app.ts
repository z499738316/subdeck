/*
 * PAT 测试公共夹具：临时 DATA_DIR + initDb + buildApp，管理员 Cookie 会话与
 * 运行时生成的令牌（不硬编码完整令牌）。所有测试结束删除临时目录。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../../src/composition/fastify-app.js';
import { injectSpeedtestProbeDeps } from '../../src/modules/b3b/aggregates/speedtest/content-source.js';
import { initDb } from '../../src/platform/db.js';
import { generateSecretKey } from '../../src/platform/crypto.js';
import { resetPatDeniedAuditThrottle } from '../../src/http/fastify/pat-audit.js';
import type { BuiltApp } from '../../src/composition/fastify-app.js';
import type { InitDbResult } from '../../src/platform/db.js';
import type { PlatformDatabase } from '../../src/types/db.js';

export const BASE_CLOCK = 1_700_000_000_000;

type Clock = {
  now(): number;
  advance(ms: number): void;
  set(next: number): void;
};

type TestContextLike = {
  after(fn: () => unknown): unknown;
};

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
  ready(): Promise<unknown>;
};

type SetupApp = {
  services?: unknown;
  inject?: (options: InjectOptions) => Promise<{
    statusCode: number;
    payload: string;
    headers?: Record<string, string | string[] | undefined> | null;
  }>;
};

type CreatePatOptions = {
  clock?: Clock;
  dataDir?: string;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  substoreBaseUrl?: string;
  b5bSpawnImpl?: unknown;
  /** 节点测速探测 seam（netConnect/lookup 注入；经模块级注入口生效）。 */
  speedtestProbeDeps?: unknown;
  backupAutoDeps?: unknown;
  [key: string]: unknown;
};

type PatMethod = string | object;
type PatUrl = string | object;

type PatInjectExtra = {
  body?: unknown;
  headers?: Record<string, string>;
  remoteAddress?: string;
  cookie?: string;
  token?: string;
};

type PatRequestExtra = {
  body?: unknown;
  headers?: Record<string, string>;
  cookie?: string;
  token?: string;
};

type SqlStatement = {
  get(...params: unknown[]): ReturnType<typeof JSON.parse>;
  all(...params: unknown[]): ReturnType<typeof JSON.parse>[];
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
};

/** 边界：node:sqlite 行形状为 Record<string, SQLOutputValue>；PAT 夹具直接读取任意列。 */
type TestDatabase = { prepare(sql: string): SqlStatement } & PlatformDatabase;

type PatContext = {
  app: TestApp;
  db: TestDatabase;
  dataDir: string;
  clock: Clock;
  cookie: string;
  accessLogs: unknown[];
  internalErrors: unknown[];
  inject(method: PatMethod, url: PatUrl, extra?: PatInjectExtra): Promise<HttpResult>;
  request(method: PatMethod, url: PatUrl, extra?: PatRequestExtra): Promise<HttpResult>;
  restart(): Promise<void>;
  createPat(overrides?: Record<string, unknown>): Promise<HttpResult>;
  createToken(overrides?: Record<string, unknown>): Promise<ReturnType<typeof JSON.parse>>;
};

type SqlAuditRow = {
  action?: string;
  target_type?: string;
  target_id?: number | null;
  target_name?: string;
  username?: string | null;
  detail?: string;
};

export function createClock(start = BASE_CLOCK): Clock {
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

async function setupAdmin(app: SetupApp): Promise<string> {
  const inject = app.inject?.bind(app);
  if (!inject) throw new Error('setupAdmin 需要 app.inject');
  const response = await inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username: 'admin', password: 'secret123' }),
  });
  return String(response.headers?.['set-cookie'] || '').split(';')[0];
}

let seq = 0;

/** buildApp 选项：S-09 需要注入 fetch/spawn 出口，默认不改变其他用例行为。 */
/** 测速探测 seam 走模块级注入口（组装层不透传）；仅本次 build 期间生效，build 后恢复。 */
async function buildWithProbeSeam(build: () => Promise<TestApp>, probeDeps: unknown) {
  if (probeDeps === undefined) return build();
  const restore = injectSpeedtestProbeDeps(probeDeps as never);
  try {
    return await build();
  } finally {
    restore();
  }
}

function appOptionsOf(
  result: InitDbResult,
  dataDir: string,
  clock: Clock,
  accessLogs: unknown[],
  internalErrors: unknown[],
  options: CreatePatOptions,
): Parameters<typeof buildApp>[0] {
  return {
    db: result.db,
    dataDir,
    patClock: clock.now,
    rateLimitNow: clock.now,
    accessLogSink: (record: unknown) => accessLogs.push(record),
    internalErrorSink: (record: unknown) => internalErrors.push(record),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.substoreBaseUrl ? { substoreBaseUrl: options.substoreBaseUrl } : {}),
    ...(options.b5bSpawnImpl ? { b5bSpawnImpl: options.b5bSpawnImpl } : {}),
    ...(options.b5bDnsLookup ? { b5bDnsLookup: options.b5bDnsLookup } : {}),
    ...(options.speedtestProbeDeps ? { speedtestProbeDeps: options.speedtestProbeDeps } : {}),
    ...(options.backupAutoDeps ? { backupAutoDeps: options.backupAutoDeps } : {}),
  };
}

interface PatCleanupHolder {
  app?: { close?: () => unknown } | null;
  db?: { close?: () => unknown } | null;
}

function registerPatCleanup(t: TestContextLike, dataDir: string, holder: PatCleanupHolder): void {
  t.after(async () => {
    try {
      await holder.app?.close?.();
    } finally {
      try {
        holder.db?.close?.();
      } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    }
  });
}

export async function createPatContext(
  t: TestContextLike,
  options: CreatePatOptions = {},
): Promise<PatContext> {
  // 拒绝审计节流是进程内状态；每个测试实例独立，避免令牌 id 复用导致跨用例误节流。
  resetPatDeniedAuditThrottle();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-pat-'));
  const holder: PatCleanupHolder = {};
  registerPatCleanup(t, dataDir, holder);
  // 聚合访问密钥/MCP 上游配置等密文路径需要 secret.key；测试用临时随机 key，不触碰仓库/生产。
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const result = initDb({ dataDir });
  holder.db = result.db;
  const clock = options.clock || createClock();
  const accessLogs: unknown[] = [];
  const internalErrors: unknown[] = [];
  const build = async () => {
    const instance = (await buildApp(
      appOptionsOf(result, dataDir, clock, accessLogs, internalErrors, options),
    )) as TestApp;
    await instance.ready();
    return instance;
  };
  const app = await buildWithProbeSeam(build, options.speedtestProbeDeps);
  holder.app = app;
  const cookie = await setupAdmin(app);
  const ctx: PatContext = {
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
      await ctx.app.close?.();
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
  return ctx;
}

async function inject(
  app: TestApp,
  method: PatMethod,
  url: PatUrl,
  extra: PatInjectExtra = {},
): Promise<HttpResult> {
  const headers: Record<string, string> = { ...(extra.headers || {}) };
  if (extra.body !== undefined && headers['content-type'] === undefined) {
    headers['content-type'] = 'application/json';
  }
  return app.inject({
    method,
    url,
    headers,
    remoteAddress: extra.remoteAddress || '203.0.113.10',
    payload: extra.body === undefined ? undefined : JSON.stringify(extra.body),
  } as InjectOptions);
}

async function request(
  app: TestApp,
  method: PatMethod,
  url: PatUrl,
  extra: PatRequestExtra = {},
): Promise<HttpResult> {
  const headers: Record<string, string> = { ...(extra.headers || {}) };
  if (extra.cookie) headers.cookie = extra.cookie;
  if (extra.token) headers.authorization = `Bearer ${extra.token}`;
  return inject(app, method, url, { ...extra, headers });
}

export function patAuth(token: string): { authorization: string } {
  return { authorization: `Bearer ${token}` };
}

export function auditRows(db: PlatformDatabase, action: string) {
  return db
    .prepare(
      'SELECT action, target_type, target_id, target_name, detail, username FROM audit_logs WHERE action = ? ORDER BY id',
    )
    .all(action)
    .map((row: SqlAuditRow) => ({ ...row, detail: JSON.parse(String(row.detail)) }));
}
