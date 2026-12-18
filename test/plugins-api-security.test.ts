/*
 * D-AC-09：10 操作契约/响应头、401/403、Cookie+CSRF、PAT 一律 403 + 审计、
 * 路由表与 handler 二次断言、限流、静态路由优先与 no-store。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPluginContext,
  nextIp,
  parseJson,
  validPackage,
  type PluginContext,
} from './helpers/plugin-fixtures.ts';
import { PLUGIN_HANDLERS } from '../src/http/fastify/routes/plugins-routes.js';
import { isCookieOnlyRoute } from '../src/modules/auth/pat/policy.js';

const SMOKE_UPDATE = {
  body: {
    manifest: {
      id: 'zz-smoke',
      name: '更新',
      version: '1.1.0',
      apiVersion: 1,
      entry: 'index.mjs',
      description: 'x',
      hook: 'rules.output.transform',
    },
    source: 'export default (i) => i.content;',
    acknowledgeRisk: true,
  },
};

const PAT_OPS: Array<[string, string, unknown?]> = [
  ['GET', '/api/v1/plugins'],
  ['GET', '/api/v1/plugins/examples/official'],
  ['POST', '/api/v1/plugins', {}],
  ['GET', '/api/v1/plugins/zz-x'],
  ['PUT', '/api/v1/plugins/zz-x', {}],
  ['PUT', '/api/v1/plugins/zz-x/bindings', { aggregateIds: [] }],
  ['POST', '/api/v1/plugins/zz-x/actions/enable', { acknowledgeRisk: true }],
  ['POST', '/api/v1/plugins/zz-x/actions/disable', {}],
  ['DELETE', '/api/v1/plugins/zz-x'],
  ['POST', '/api/v1/plugins/zz-x/actions/test', { content: 'x' }],
];

async function createPat(ctx: PluginContext, permission: 'readonly' | 'readwrite') {
  const response = await ctx.request('POST', '/api/v1/settings/access-tokens', {
    body: { name: `zz-${permission}-${Date.now()}`, permission },
    remoteAddress: nextIp(),
  });
  assert.equal(response.statusCode, 201, response.payload);
  return (parseJson(response).data as { token: string }).token;
}

function errorOf(result: { payload: string }) {
  return (JSON.parse(result.payload).error || {}) as {
    code?: string;
    fieldErrors?: Array<{ path: string; message: string }>;
    requestId?: string;
  };
}

test('10 操作契约冒烟：成功/201 Location/204 空体、所有响应 no-store 与 requestId', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  const list = await ctx.request('GET', '/api/v1/plugins');
  assert.equal(list.statusCode, 200);
  assert.equal(list.headers['cache-control'], 'no-store');
  const example = await ctx.request('GET', '/api/v1/plugins/examples/official');
  assert.equal(example.statusCode, 200);
  assert.equal(
    (parseJson(example).data as { manifest: { id: string } }).manifest.id,
    'rules-append-example',
  );
  assert.equal(example.headers['cache-control'], 'no-store');
  const pkg = validPackage('export default (i) => i.content;', { id: 'zz-smoke' });
  const install = await ctx.install({ ...pkg, acknowledgeRisk: true });
  assert.equal(install.statusCode, 201, install.payload);
  assert.equal(install.headers.location, '/api/v1/plugins/zz-smoke');
  assert.equal(install.headers['cache-control'], 'no-store');
  const detail = await ctx.request('GET', '/api/v1/plugins/zz-smoke');
  assert.equal(detail.statusCode, 200);
  assert.equal(detail.headers['cache-control'], 'no-store');
  const binding = await ctx.bind('zz-smoke', [agg.aggregateId]);
  assert.equal(binding.statusCode, 200);
  const enabled = await ctx.enable('zz-smoke', true);
  assert.equal(enabled.statusCode, 200);
  const tested = await ctx.request('POST', '/api/v1/plugins/zz-smoke/actions/test', {
    body: { content: 'hello' },
    remoteAddress: nextIp(),
  });
  assert.equal(tested.statusCode, 200);
  assert.equal((parseJson(tested).data as { output: string }).output, 'hello');
  const updated = await ctx.request('PUT', '/api/v1/plugins/zz-smoke', SMOKE_UPDATE);
  assert.equal(updated.statusCode, 200, updated.payload);
  const disabled = await ctx.disable('zz-smoke');
  assert.equal(disabled.statusCode, 200);
  const removed = await ctx.request('DELETE', '/api/v1/plugins/zz-smoke', {
    remoteAddress: nextIp(),
  });
  assert.equal(removed.statusCode, 204);
  assert.equal(removed.body, '');
  assert.equal(removed.headers['cache-control'], 'no-store');
  const notFound = await ctx.request('GET', '/api/v1/plugins/zz-smoke');
  assert.equal(notFound.statusCode, 404);
  assert.equal(errorOf(notFound).code, 'plugin_not_found');
  assert.equal(notFound.headers['cache-control'], 'no-store');
  assert.ok(notFound.headers['x-request-id']);
  assert.ok(errorOf(notFound).requestId);
});

test('未登录全部 10 操作 401；PAT（只读/读写）全部 403 + pat.write_denied cookie_only', async (t) => {
  const ctx = await createPluginContext(t);
  for (const [method, url, body] of PAT_OPS) {
    const response = await ctx.request(method, url, {
      body,
      noCookie: true,
      remoteAddress: nextIp(),
    });
    assert.equal(response.statusCode, 401, `${method} ${url}: ${response.payload}`);
    assert.equal(response.headers['cache-control'], 'no-store');
  }
  for (const permission of ['readonly', 'readwrite'] as const) {
    const token = await createPat(ctx, permission);
    for (const [method, url, body] of PAT_OPS) {
      const response = await ctx.request(method, url, {
        body,
        token,
        noCookie: true,
        remoteAddress: nextIp(),
      });
      assert.equal(response.statusCode, 403, `${permission} ${method} ${url}: ${response.payload}`);
      assert.equal(errorOf(response).code, 'forbidden');
      assert.equal(response.headers['cache-control'], 'no-store');
    }
  }
  const denied = ctx
    .audit('pat.write_denied')
    .filter((row) => (row.detail as { reason?: string }).reason === 'cookie_only');
  assert.ok(denied.length >= 20, `PAT 拒绝审计数量：${denied.length}`);
  for (const row of denied) {
    const detail = row.detail as { path?: string; reason?: string; method?: string };
    assert.equal(detail.reason, 'cookie_only');
    assert.ok(String(detail.path).startsWith('/api/v1/plugins'));
  }
  for (const url of [
    '/api/v1/plugins',
    '/api/v1/plugins/examples/official',
    '/api/v1/plugins/:id',
    '/api/v1/plugins/:id/bindings',
    '/api/v1/plugins/:id/actions/enable',
    '/api/v1/plugins/:id/actions/disable',
    '/api/v1/plugins/:id/actions/test',
  ]) {
    assert.equal(isCookieOnlyRoute(url, 'GET'), true, url);
  }
});

test('handler 层二次 PAT 断言：绕过路由策略直接调用也 403 并写 cookie_only 审计', async () => {
  const audits: Array<Record<string, unknown>> = [];
  const context = {
    auditWriter: { write: (entry: Record<string, unknown>) => audits.push(entry) },
    getAuthService: async () => ({ getAdminUsername: () => 'admin' }),
  };
  const handlers = Object.values(PLUGIN_HANDLERS) as Array<
    (ctx: unknown, req: unknown, reply: unknown) => Promise<unknown>
  >;
  let index = 0;
  for (const handler of handlers) {
    index += 1;
    const request = {
      method: 'POST',
      url: '/api/v1/plugins/zz-x/actions/test',
      id: `req-${index}`,
      auth: { kind: 'pat', tokenId: 900 + index, tokenName: 't', permission: 'readwrite' },
      headers: {},
      params: { id: 'zz-x' },
      body: {},
      query: {},
      raw: {
        url: '/api/v1/plugins/zz-x/actions/test',
        headers: {},
        socket: { remoteAddress: '127.0.0.1' },
        connection: { remoteAddress: '127.0.0.1' },
      },
    };
    await assert.rejects(
      () => handler(context, request, {}),
      (error: { status?: number; extra?: { code?: string } }) =>
        error.status === 403 && error.extra?.code === 'forbidden',
    );
  }
  assert.equal(audits.length, handlers.length);
  for (const entry of audits) {
    assert.equal(entry.action, 'pat.write_denied');
    assert.equal((entry.detail as { reason?: string }).reason, 'cookie_only');
  }
});

test('Cookie 写操作 CSRF：缺/错 token 或跨源 Origin 403；无 Origin 非浏览器例外保持', async (t) => {
  const ctx = await createPluginContext(t);
  const pkg = validPackage('export default (i) => i.content;', { id: 'zz-csrf' });
  const missing = await ctx.request('POST', '/api/v1/plugins', {
    body: { ...pkg, acknowledgeRisk: true },
    headers: { host: 'localhost', origin: 'http://localhost' },
    remoteAddress: nextIp(),
  });
  assert.equal(missing.statusCode, 403, missing.payload);
  assert.ok(['forbidden', 'csrf_origin_mismatch'].includes(errorOf(missing).code || ''));
  const wrong = await ctx.request('POST', '/api/v1/plugins', {
    body: { ...pkg, acknowledgeRisk: true },
    headers: { host: 'localhost', origin: 'http://localhost', 'x-csrf-token': 'bad' },
    remoteAddress: nextIp(),
  });
  assert.equal(wrong.statusCode, 403, wrong.payload);
  assert.ok(['forbidden', 'csrf_origin_mismatch'].includes(errorOf(wrong).code || ''));
  const cross = await ctx.request('POST', '/api/v1/plugins', {
    body: { ...pkg, acknowledgeRisk: true },
    headers: { host: 'localhost', origin: 'http://other.example' },
    remoteAddress: nextIp(),
  });
  assert.equal(cross.statusCode, 403, cross.payload);
  assert.equal(errorOf(cross).code, 'csrf_origin_mismatch');
  const nonBrowser = await ctx.request('POST', '/api/v1/plugins', {
    body: { ...pkg, acknowledgeRisk: true },
    remoteAddress: nextIp(),
  });
  assert.equal(nonBrowser.statusCode, 201, nonBrowser.payload);
});

test('限流：安装/更新/试运行 10 次/60 秒，绑定/启停/卸载 30 次/60 秒；GET 不限流', async (t) => {
  const ctx = await createPluginContext(t);
  const ip = '203.0.113.91';
  for (let index = 0; index < 10; index += 1) {
    const id = `zz-rl-${String(index).padStart(2, '0')}`;
    const result = await ctx.request('POST', '/api/v1/plugins', {
      body: { ...validPackage('export default (i) => i.content;', { id }), acknowledgeRisk: true },
      remoteAddress: ip,
    });
    assert.equal(result.statusCode, 201, `install ${index}: ${result.payload}`);
  }
  const limited = await ctx.request('POST', '/api/v1/plugins', {
    body: {
      ...validPackage('export default (i) => i.content;', { id: 'zz-rl-over' }),
      acknowledgeRisk: true,
    },
    remoteAddress: ip,
  });
  assert.equal(limited.statusCode, 429);
  assert.equal(errorOf(limited).code, 'rate_limited');
  assert.match(String(limited.headers['retry-after']), /^\d+$/);
  assert.equal(limited.headers['cache-control'], 'no-store');
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  const bindIp = '203.0.113.92';
  for (let index = 0; index < 30; index += 1) {
    const result = await ctx.request('PUT', '/api/v1/plugins/zz-rl-00/bindings', {
      body: { aggregateIds: [] },
      remoteAddress: bindIp,
    });
    assert.equal(result.statusCode, 200, `bind ${index}: ${result.payload}`);
  }
  const bindLimited = await ctx.request('PUT', '/api/v1/plugins/zz-rl-00/bindings', {
    body: { aggregateIds: [agg.aggregateId] },
    remoteAddress: bindIp,
  });
  assert.equal(bindLimited.statusCode, 429);
  assert.equal(errorOf(bindLimited).code, 'rate_limited');
  assert.match(String(bindLimited.headers['retry-after']), /^\d+$/);
  for (let index = 0; index < 15; index += 1) {
    const list = await ctx.request('GET', '/api/v1/plugins', { remoteAddress: ip });
    assert.equal(list.statusCode, 200, `GET ${index}`);
  }
});

test('静态路由优先：id 为 examples/official 的插件不与官方示例端点冲突', async (t) => {
  const ctx = await createPluginContext(t);
  const install = await ctx.install(
    {
      ...validPackage('export default (i) => i.content;', { id: 'examples' }),
      acknowledgeRisk: true,
    },
    { remoteAddress: nextIp() },
  );
  assert.equal(install.statusCode, 201, install.payload);
  const detail = await ctx.request('GET', '/api/v1/plugins/examples');
  assert.equal(detail.statusCode, 200);
  assert.equal((parseJson(detail).data as { id: string }).id, 'examples');
  const official = await ctx.request('GET', '/api/v1/plugins/examples/official');
  assert.equal(official.statusCode, 200);
  assert.equal(
    (parseJson(official).data as { manifest: { id: string } }).manifest.id,
    'rules-append-example',
  );
});
