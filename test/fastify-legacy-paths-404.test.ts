/*
 * AC-01 旧路径统一 404 守卫（4.1.0）：
 * - /deck 面、旧 /cc、旧 /api/host/*、/i、/status-page 一律 404，无 Location、无 3xx；
 * - 旧 /cc 不触达上游、不写 AI 访问日志；旧 /api/host/report 不写采样/不更新 last_seen；
 * - 旧 /i/<id> 不消耗短链（随后 GET /install/<id> 仍 200）；
 * - 旧 /status-page/<slug> 不进入状态页渲染器（同一 slug 的 /status/<slug> 仍 200）。
 * 这些字面量必须保留为“必须 404”守卫，不能为了通过测试删干净。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { createStaticFixture } from './helpers/static-fixture.ts';
import { createStubAuthService } from './helpers/fastify-test-app.ts';
import {
  accessLogRows,
  closeB5a,
  createB5aApp,
  seedAiAggregate,
  seedAiResource,
} from './helpers/b5a-app.ts';
import { closeB4, createB4App } from './helpers/b4-app.ts';
import { seedHost } from './helpers/b4-fixtures.ts';
import { rawRequest } from './helpers/b4-raw-http.ts';

type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: unknown;
};
type HttpResult = { statusCode: number; payload: string; headers: Record<string, string> };
type InjectedApp = Awaited<ReturnType<typeof buildApp>> & {
  inject: (options: InjectOptions) => Promise<HttpResult>;
};
type BuildAppSeam = (options: object) => Promise<InjectedApp>;
type B5aContextBase = Awaited<ReturnType<typeof createB5aApp>>;
type B4ContextBase = Awaited<ReturnType<typeof createB4App>>;
type TestApp = B5aContextBase['app'] & { inject: (options: InjectOptions) => Promise<HttpResult> };
type B5aContext = Omit<B5aContextBase, 'app'> & { app: TestApp };
type RequestOptions = { body?: unknown; headers?: Record<string, string>; contentType?: string };
type B4Context = Omit<B4ContextBase, 'app' | 'request'> & {
  app: B4ContextBase['app'] & { inject: (options: InjectOptions) => Promise<HttpResult> };
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};
type RawResponse = { status: number; headers: Record<string, string> };
type SeedResourceOptions = Parameters<typeof seedAiResource>[1] & { slug: string };
type SeedAggregateOptions = Parameters<typeof seedAiAggregate>[1] & { slug: string };

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
const DECK_URLS = [
  '/deck',
  '/deck/',
  '/deck/health',
  '/deck/health/',
  '/deck/assets/app.js',
  '/deck/favicon.svg',
  '/deck/api/v1/auth/me',
  '/deck/api/v1/unknown',
  '/deck/api/auth/me',
  '/deck/i/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  '/deck/status/some-page',
  '/deck/sub/some-agg',
  '/deck/profile/some-agg',
  '/deck/rules/proxy/some-agg',
];

function assertLegacy404(response: HttpResult, label: string) {
  assert.equal(response.statusCode, 404, `${label} 必须 404，实际 ${response.statusCode}`);
  assert.equal(response.headers.location, undefined, `${label} 不得带 Location`);
  assert.ok(!(response.statusCode >= 300 && response.statusCode < 400), `${label} 不得 3xx`);
  assert.notEqual(response.statusCode, 405, `${label} 不得 405`);
  assert.notEqual(response.statusCode, 200, `${label} 不得 200`);
}

test('AC-01 /deck 全方法 404，不跳转、不返回工作台 HTML、不设置会话 Cookie', async (t) => {
  const fixture = createStaticFixture('subdeck-legacy-deck-');
  // 即使 public/deck/** 被误放入，旧前缀也不得经静态层命中。
  fs.mkdirSync(path.join(fixture.root, 'deck'), { recursive: true });
  fs.writeFileSync(path.join(fixture.root, 'deck', 'leak.txt'), 'LEAK');
  const app = (await (buildApp as BuildAppSeam)({
    staticRoot: fixture.root,
    authService: createStubAuthService(),
  })) as InjectedApp;
  t.after(async () => {
    await app.close?.();
    fixture.cleanup();
  });
  for (const url of DECK_URLS) {
    for (const method of METHODS) {
      assertLegacy404(await app.inject({ method, url }), `${method} ${url}`);
    }
  }
  const leak = await app.inject({ method: 'GET', url: '/deck/leak.txt' });
  assertLegacy404(leak, 'GET /deck/leak.txt');
  const root = await app.inject({ method: 'GET', url: '/deck/' });
  assert.equal(root.payload.includes('id="root"'), false, '/deck/ 不得返回 index.html');
});

test('AC-01 /deck/api/v1/auth/login 不建立会话、无 Set-Cookie', async (t) => {
  const fixture = createStaticFixture('subdeck-legacy-login-');
  const app = (await (buildApp as BuildAppSeam)({
    staticRoot: fixture.root,
    authService: createStubAuthService(),
  })) as InjectedApp;
  t.after(async () => {
    await app.close?.();
    fixture.cleanup();
  });
  const response = await app.inject({
    method: 'POST',
    url: '/deck/api/v1/auth/login',
    payload: { username: 'admin', password: 'synthetic-password' },
  });
  assertLegacy404(response, 'POST /deck/api/v1/auth/login');
  assert.equal(response.headers['set-cookie'], undefined);
});

test('AC-01 旧 /cc 任意方法 404，不触达上游、不写 AI 访问日志', async (t) => {
  let upstreamCalls = 0;
  const ctx = (await createB5aApp({
    fetchImpl: async () => {
      upstreamCalls += 1;
      throw new Error('旧 /cc 不应触达上游');
    },
    seed: ({ db, key }: { db: B5aContextBase['db']; key: B5aContextBase['key'] }) => {
      const resourceId = seedAiResource(db, { slug: 'legacy-cc-res' } as SeedResourceOptions);
      void key;
      seedAiAggregate(db, {
        slug: 'legacy-cc-agg',
        token: 'legacy-cc-token',
        targets: [
          {
            resourceId,
            model: 'claude-test',
            mapping: 'claude-test',
            type: 'chat',
            priority: 10,
            weight: 10,
          },
        ],
      } as SeedAggregateOptions);
    },
  })) as B5aContext;
  t.after(() => closeB5a(ctx));
  const urls = [
    '/cc/legacy-cc-agg/v1/models',
    '/cc/legacy-cc-agg/v1/messages',
    '/cc/legacy-cc-agg/v1/chat/completions',
    '/cc/legacy-cc-agg/api/hello',
    '/cc',
  ];
  for (const url of urls) {
    for (const method of ['GET', 'HEAD', 'POST', 'OPTIONS']) {
      const response = await ctx.app.inject({
        method,
        url,
        headers: { authorization: 'Bearer legacy-cc-token' },
        payload: method === 'GET' || method === 'HEAD' ? undefined : { model: 'x', messages: [] },
      });
      assertLegacy404(response, `${method} ${url}`);
    }
  }
  assert.equal(upstreamCalls, 0, '旧 /cc 不得触达上游');
  assert.deepEqual(accessLogRows(ctx.db, { slug: 'legacy-cc-agg' }), []);
});

test('AC-01 旧 /api/host/* 404，不写采样、不更新 last_seen、不下发产物', async (t) => {
  const ctx = (await createB4App()) as B4Context;
  t.after(() => closeB4(ctx));
  const host = seedHost(ctx.db, requireKey(ctx), { name: 'legacy-host' });
  const { token } = host;
  const before = {
    samples: Number(requireRow(ctx.db, 'SELECT COUNT(*) AS c FROM host_samples').c),
    lastSeen: requireRow(ctx.db, 'SELECT last_seen_ms FROM hosts WHERE id = ?', host.id)
      .last_seen_ms,
  };
  const report = await ctx.app.inject({
    method: 'POST',
    url: '/api/host/report',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    payload: { ts: Date.now(), cpu: 1 },
  });
  assertLegacy404(report, 'POST /api/host/report');
  for (const file of ['SHA256SUMS', 'install.sh', 'linux-amd64']) {
    const asset = await ctx.app.inject({
      method: 'GET',
      url: `/api/host/agent/${ctx.agentVersion}/${file}`,
    });
    assertLegacy404(asset, `GET /api/host/agent/${ctx.agentVersion}/${file}`);
  }
  const after = {
    samples: Number(requireRow(ctx.db, 'SELECT COUNT(*) AS c FROM host_samples').c),
    lastSeen: requireRow(ctx.db, 'SELECT last_seen_ms FROM hosts WHERE id = ?', host.id)
      .last_seen_ms,
  };
  assert.deepEqual(after, before, '旧上报不得写采样或更新最后采样时间');
});

// 批次 10j：单行查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(db: B4Context['db'], sql: string, ...params: Array<string | number>) {
  const row = db.prepare(sql).get(...params);
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

// 批次 10j：B4 上下文默认生成 secret.key；缺失即失败（与直接解引用等价的显式守卫）。
function requireKey(context: { key: Buffer | null }): Buffer {
  assert.ok(context.key, 'secret.key 未生成');
  return context.key;
}

function assertRawLegacy404(response: RawResponse, label: string) {
  assert.equal(response.status, 404, `${label} 必须 404`);
  assert.equal(response.headers.location, undefined, `${label} 不得带 Location`);
  assert.ok(!(response.status >= 300 && response.status < 400), `${label} 不得 3xx`);
}

async function createInstallLink(ctx: B4Context, hostId: number) {
  const response = await ctx.request('POST', `/api/v1/hosts/${hostId}/actions/install-link`, {
    body: { base: 'https://example.test' },
  });
  assert.equal(response.statusCode, 200, response.payload);
  const data = JSON.parse(response.payload).data;
  return data.url.split('/install/')[1];
}

test('AC-01 旧 /i/<id> 404 且不消耗短链；/install/<id> 仍为一次性兑换', async (t) => {
  const ctx = (await createB4App()) as B4Context;
  t.after(() => closeB4(ctx));
  const host = seedHost(ctx.db, requireKey(ctx), { name: 'legacy-link-host' });
  const id = await createInstallLink(ctx, host.id);
  const port = Number(new URL(await ctx.listen()).port);
  for (const method of ['GET', 'HEAD']) {
    assertRawLegacy404(await rawRequest(port, { method, path: `/i/${id}` }), `${method} /i/${id}`);
  }
  const redeemed = await rawRequest(port, { method: 'GET', path: `/install/${id}` });
  assert.equal(redeemed.status, 200, '旧 /i 不得消耗短链');
  assert.match(String(redeemed.headers['content-type']), /^text\/x-shellscript/);
  const second = await rawRequest(port, { method: 'GET', path: `/install/${id}` });
  assert.equal(second.status, 404, '短链仍是一次性兑换');
});

test('AC-01 旧 /status-page/<slug> 404；/status/<slug> 仍渲染', async (t) => {
  const ctx = (await createB4App()) as B4Context;
  t.after(() => closeB4(ctx));
  const updated = await ctx.request('PUT', '/api/v1/status-pages/current', {
    body: { enabled: true, tokenRequired: false },
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  const path = JSON.parse(updated.payload).data.path;
  assert.match(path, /^\/status\/[^/]+$/);
  const slug = path.slice('/status/'.length);
  const port = Number(new URL(await ctx.listen()).port);
  assertRawLegacy404(
    await rawRequest(port, { path: `/status-page/${slug}` }),
    `/status-page/${slug}`,
  );
  const current = await rawRequest(port, { path: `/status/${slug}` });
  assert.equal(current.status, 200, '/status/<slug> 仍可用');
  assert.equal(current.headers.etag, undefined);
});
