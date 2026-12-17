/*
 * 插件测试公共夹具：临时 DATA_DIR + initDb + buildApp（可注入时钟/spawn spy/logger）
 * + 管理员 Cookie 会话 + 规则资源/聚合/插件操作与公开请求助手。
 * 只使用临时目录与 example.com 占位；测试结束清理临时目录与子进程。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn as realSpawn } from 'node:child_process';
import { initDb } from '../../src/platform/db.js';
import { generateSecretKey } from '../../src/platform/crypto.js';
import { buildApp } from '../../src/composition/fastify-app.js';
import { createLogger } from '../../src/infra/logger.js';
import type { BuiltApp } from '../../src/composition/fastify-app.js';
import type { PlatformDatabase } from '../../src/types/db.js';

export const BASE_CLOCK = 1_700_000_000_000;

export interface TestClock {
  now(): number;
  advance(ms: number): void;
  set(value: number): void;
}

export function makeClock(start = BASE_CLOCK): TestClock {
  let current = start;
  return {
    now: () => current,
    advance: (ms) => {
      current += ms;
    },
    set: (value) => {
      current = value;
    },
  };
}

export interface SpawnCall {
  cmd: string;
  args: string[];
  options: Record<string, unknown>;
}

export interface PluginHttpResult {
  statusCode: number;
  payload: string;
  body: string;
  rawPayload: Buffer;
  headers: Record<string, string>;
  json(): unknown;
}

type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
  remoteAddress?: string;
};

type TestApp = Omit<BuiltApp, 'listen'> & {
  inject(options: InjectOptions): Promise<PluginHttpResult>;
  ready(): Promise<unknown>;
};

export interface PluginContext {
  app: TestApp;
  db: PlatformDatabase;
  dataDir: string;
  clock: TestClock;
  cookie: string;
  spawnCalls: SpawnCall[];
  allPids: number[];
  activePids: Set<number>;
  logs: string[];
  request(
    method: string,
    url: string,
    options?: {
      body?: unknown;
      headers?: Record<string, string>;
      token?: string;
      remoteAddress?: string;
      rawPayload?: string;
      noCookie?: boolean;
    },
  ): Promise<PluginHttpResult>;
  publicGet(
    pathname: string,
    options?: { method?: string; headers?: Record<string, string> },
  ): Promise<PluginHttpResult>;
  createAggregate(options?: {
    ruleType?: 'proxy' | 'replace' | 'toc';
    format?: 'text' | 'yaml';
    content?: string;
  }): Promise<{ aggregateId: number; slug: string }>;
  install(body: unknown, options?: { remoteAddress?: string }): Promise<PluginHttpResult>;
  bind(id: string, aggregateIds: number[]): Promise<PluginHttpResult>;
  enable(id: string, ack?: unknown): Promise<PluginHttpResult>;
  disable(id: string): Promise<PluginHttpResult>;
  audit(action: string): Array<Record<string, unknown>>;
  restart(): Promise<void>;
}

let seq = 0;
let ipSeq = 10;

export function nextIp(): string {
  ipSeq += 1;
  return `203.0.113.${ipSeq}`;
}

function wrapSpawn(
  ctx: { spawnCalls: SpawnCall[]; allPids: number[]; activePids: Set<number> },
  cmd: string,
  args: string[],
  options: Record<string, unknown>,
) {
  ctx.spawnCalls.push({ cmd, args, options });
  const child = realSpawn(cmd, args, options as never);
  if (typeof child.pid === 'number') {
    ctx.allPids.push(child.pid);
    ctx.activePids.add(child.pid);
    child.on('exit', () => ctx.activePids.delete(child.pid as number));
  }
  return child;
}

function jsonOf(result: PluginHttpResult): Record<string, unknown> {
  return JSON.parse(result.payload) as Record<string, unknown>;
}

function createRequest(ctx: PluginContext) {
  return async (
    method: string,
    url: string,
    options: {
      body?: unknown;
      headers?: Record<string, string>;
      token?: string;
      remoteAddress?: string;
      rawPayload?: string;
      noCookie?: boolean;
    } = {},
  ): Promise<PluginHttpResult> => {
    const headers: Record<string, string> = { ...(options.headers || {}) };
    if (!options.noCookie && ctx.cookie) headers.cookie = ctx.cookie;
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    let payload: string | undefined = options.rawPayload;
    if (options.body !== undefined) {
      if (headers['content-type'] === undefined) headers['content-type'] = 'application/json';
      payload = JSON.stringify(options.body);
    }
    return ctx.app.inject({
      method,
      url,
      headers,
      payload,
      remoteAddress: options.remoteAddress || '203.0.113.10',
    });
  };
}

async function setupAdmin(app: TestApp): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username: 'admin', password: 'admin-pass-123' }),
  });
  assert.equal(response.statusCode, 201, response.payload);
  return String(response.headers['set-cookie'] || '').split(';')[0];
}

function createAggregate(ctx: PluginContext) {
  return async (
    options: {
      ruleType?: 'proxy' | 'replace' | 'toc';
      format?: 'text' | 'yaml';
      content?: string;
    } = {},
  ) => {
    seq += 1;
    const ruleType = options.ruleType || 'proxy';
    const format = options.format || 'text';
    const defaultContent =
      ruleType === 'toc'
        ? JSON.stringify([{ name: `t${seq}`, rule: 'div.chapter' }])
        : JSON.stringify([{ name: `r${seq}`, pattern: 'a+', replacement: 'b' }]);
    const content =
      options.content || (ruleType === 'proxy' ? 'DOMAIN,alpha.example,PROXY\n' : defaultContent);
    const resource = await ctx.request('POST', '/api/v1/resources', {
      body: {
        name: `zz-p-${seq}`,
        kind: 'rules',
        ruleType,
        behavior: 'classical',
        format,
        content,
      },
    });
    assert.equal(resource.statusCode, 201, resource.payload);
    const resourceId = (jsonOf(resource).data as { resource: { id: number } }).resource.id;
    const slug = `zz-agg-${seq}-${Date.now()}`;
    const config =
      ruleType === 'proxy' ? { ruleType, behavior: 'classical', format } : { ruleType };
    const aggregate = await ctx.request('POST', '/api/v1/aggregates', {
      body: { name: `zz-p-${seq}`, slug, kind: 'rules', ruleIds: [resourceId], config },
    });
    assert.equal(aggregate.statusCode, 201, aggregate.payload);
    const id = (jsonOf(aggregate).data as { aggregate: { id: number } }).aggregate.id;
    return { aggregateId: id, slug };
  };
}

function createOperations(ctx: PluginContext) {
  return {
    install: async (body: unknown, options: { remoteAddress?: string } = {}) =>
      ctx.request('POST', '/api/v1/plugins', { body, ...options }),
    bind: async (id: string, aggregateIds: number[]) =>
      ctx.request('PUT', `/api/v1/plugins/${id}/bindings`, { body: { aggregateIds } }),
    enable: async (id: string, ack: unknown = true) =>
      ctx.request('POST', `/api/v1/plugins/${id}/actions/enable`, {
        body: ack === undefined ? {} : { acknowledgeRisk: ack },
      }),
    disable: async (id: string) =>
      ctx.request('POST', `/api/v1/plugins/${id}/actions/disable`, { body: {} }),
    audit: (action: string) =>
      ctx.db
        .prepare('SELECT * FROM audit_logs WHERE action = ? ORDER BY id ASC')
        .all(action)
        .map((row) => ({
          ...row,
          detail: JSON.parse(String((row as { detail?: unknown }).detail || '{}')),
        })),
  };
}

type AppBuilder = () => Promise<TestApp>;

function createAppBuilder(
  created: { db: PlatformDatabase },
  dataDir: string,
  clock: TestClock,
  logs: string[],
  tracker: { spawnCalls: SpawnCall[]; allPids: number[]; activePids: Set<number> },
): AppBuilder {
  return async () =>
    (await buildApp({
      db: created.db,
      dataDir,
      pluginClock: clock.now,
      pluginLogger: createLogger({ sink: (line) => logs.push(line) }),
      pluginSpawnImpl: (cmd: string, args: string[], options: Record<string, unknown>) =>
        wrapSpawn(tracker, cmd, args, options),
    })) as unknown as TestApp;
}

function attachContextMethods(ctx: PluginContext, build: AppBuilder): void {
  ctx.request = createRequest(ctx);
  ctx.publicGet = (pathname, options = {}) =>
    ctx.app.inject({
      method: options.method || 'GET',
      url: pathname,
      headers: options.headers || {},
    });
  ctx.createAggregate = createAggregate(ctx);
  Object.assign(ctx, createOperations(ctx));
  ctx.restart = async () => {
    await ctx.app.close?.();
    ctx.app = await build();
    await ctx.app.ready();
  };
}

function registerPluginCleanup(
  t: { after(fn: () => unknown): unknown },
  ctx: PluginContext,
  db: PlatformDatabase,
  dataDir: string,
): void {
  t.after(async () => {
    try {
      await ctx.app.close?.();
    } catch {
      /* 已关闭或关闭失败不阻塞清理 */
    }
    try {
      db.close();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
}

export async function createPluginContext(t: {
  after(fn: () => unknown): unknown;
}): Promise<PluginContext> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-plugins-'));
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const created = initDb({ dataDir });
  const clock = makeClock();
  const logs: string[] = [];
  const tracker = {
    spawnCalls: [] as SpawnCall[],
    allPids: [] as number[],
    activePids: new Set<number>(),
  };
  const build = createAppBuilder(created, dataDir, clock, logs, tracker);
  const app = await build();
  await app.ready();
  const cookie = await setupAdmin(app);
  const ctx = { app, db: created.db, dataDir, clock, cookie, ...tracker, logs } as PluginContext;
  attachContextMethods(ctx, build);
  registerPluginCleanup(t, ctx, created.db, dataDir);
  return ctx;
}

export interface PluginServiceHandle {
  applyRulesTransform(aggregateId: number, input: Record<string, unknown>): Promise<string | null>;
}

export function pluginsServiceOf(ctx: PluginContext): PluginServiceHandle {
  return (ctx.app as unknown as { services: { plugins: PluginServiceHandle } }).services.plugins;
}

export function validManifest(overrides: Record<string, unknown> = {}) {
  return {
    id: 'zz-test-plugin',
    name: '测试插件',
    version: '1.0.0',
    apiVersion: 1,
    entry: 'index.mjs',
    description: '测试用插件',
    hook: 'rules.output.transform',
    ...overrides,
  };
}

export function validPackage(
  source = 'export default (input) => input.content;',
  manifestOverrides: Record<string, unknown> = {},
) {
  return { manifest: validManifest(manifestOverrides), source };
}

export function probeSource(): string {
  return `export default (input) => JSON.stringify({
    keys: Object.keys(input).sort(),
    contentType: input.contentType,
    ruleType: input.ruleType,
    format: input.format,
    length: input.content.length,
    content: input.content,
    hasPrototype: Object.getPrototypeOf(input) === Object.prototype,
  });`;
}

export async function installOfficial(
  ctx: PluginContext,
  aggregateIds: number[],
  { enable = true }: { enable?: boolean } = {},
): Promise<{ id: string; detail: Record<string, unknown> }> {
  const example = await ctx.request('GET', '/api/v1/plugins/examples/official');
  const pkg = (jsonOf(example).data as Record<string, unknown>) || {};
  const installed = await ctx.install({ ...pkg, acknowledgeRisk: true });
  assert.equal(installed.statusCode, 201, installed.payload);
  const id = String((jsonOf(installed).data as { id: string }).id);
  const bound = await ctx.bind(id, aggregateIds);
  assert.equal(bound.statusCode, 200, bound.payload);
  if (enable) {
    const enabled = await ctx.enable(id, true);
    assert.equal(enabled.statusCode, 200, enabled.payload);
  }
  return { id, detail: jsonOf(installed).data as Record<string, unknown> };
}

export function parseJson(result: PluginHttpResult): Record<string, unknown> {
  return JSON.parse(result.payload) as Record<string, unknown>;
}
