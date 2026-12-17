import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB5b, createB5bApp } from './helpers/b5b-app.ts';

type B5bContext = Awaited<ReturnType<typeof createB5bApp>>;
type HttpResult = Awaited<ReturnType<B5bContext['request']>>;
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  origin?: string | null;
};
type Context = Omit<B5bContext, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};
type TokenItem = { id: number; prefix: string; status: string };

async function setup(t: TestContext) {
  const ctx = (await createB5bApp({ withAdmin: true })) as Context;
  t.after(() => closeB5b(ctx));
  return ctx;
}

async function createToken(
  ctx: Context,
  url = '/api/v1/mcp/tokens',
  body: Record<string, unknown> = {},
) {
  const created = await ctx.request('POST', url, {
    body: { name: 'B5b Token', profile: 'full', rateLimit: 60, ...body },
  });
  return created;
}

test('B5b-AC-03 tools 三种形态、未知工具、空变更与 reset', async (t: TestContext) => {
  const ctx = await setup(t);
  const current = await ctx.request('GET', '/api/v1/mcp/tools');
  assert.equal(current.status, 200, current.text);
  assert.ok(current.json.data.tools.length > 0);
  assert.equal(current.json.data.profiles.length, 4);
  assert.equal(current.json.data.categories.length, 7);

  const prefs = await ctx.request('PUT', '/api/v1/mcp/tools', {
    body: { prefs: { list_resources: false } },
  });
  assert.equal(prefs.status, 200, prefs.text);
  assert.equal(prefs.json.data.changed, 1);

  const category = await ctx.request('PUT', '/api/v1/mcp/tools', {
    body: { category: 'content', enabled: false },
  });
  assert.equal(category.status, 200, category.text);
  assert.ok(category.json.data.tools.length > 0);

  const combined = await ctx.request('PUT', '/api/v1/mcp/tools', {
    body: { tools: { list_resources: true }, categories: { content: true } },
  });
  assert.equal(combined.status, 200, combined.text);

  const unknown = await ctx.request('PUT', '/api/v1/mcp/tools', {
    body: { prefs: { not_a_tool: true } },
  });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.json.error.code, 'unknown_tool');
  assert.equal(unknown.json.error.details.tool, 'not_a_tool');
  assert.equal(Object.hasOwn(unknown.json.error, 'tool'), false);

  const empty = await ctx.request('PUT', '/api/v1/mcp/tools', { body: {} });
  assert.equal(empty.status, 400);
  assert.equal(empty.json.error.code, 'invalid_params');

  const reset = await ctx.request('POST', '/api/v1/mcp/tools/actions/reset', { body: {} });
  assert.equal(reset.status, 200, reset.text);
  assert.equal(reset.json.data.changed, true);
  assert.ok(reset.json.data.config);
});

async function assertProfiles(ctx: Context) {
  const profiles = await ctx.request('GET', '/api/v1/mcp/profiles');
  assert.equal(profiles.status, 200, profiles.text);
  assert.deepEqual(
    profiles.json.data.map((item: { key: string }) => item.key),
    ['readonly', 'builder', 'full', 'admin'],
  );
  assert.equal(profiles.json.pagination.total, 4);
}

async function assertTokenCreateAndList(ctx: Context) {
  const created = await createToken(ctx);
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.data.plaintext.length, 51);
  assert.equal(Object.hasOwn(created.json.data, 'token'), false);
  const item = created.json.data.item;
  assert.equal(item.prefix.length, 12);
  assert.equal(item.status, 'active');

  const list = await ctx.request('GET', '/api/v1/mcp/tokens');
  assert.equal(list.status, 200, list.text);
  const text = list.text;
  assert.equal(text.includes(created.json.data.plaintext), false);
  assert.equal(text.includes('token_hash'), false);
  assert.equal(text.includes('tokenHash'), false);
  const meta = list.json.meta;
  assert.equal(meta.endpointType, 'resource');
  assert.equal(meta.endpointId, 0);
  assert.deepEqual(meta.summary, { active: 1, expired: 0, revoked: 0 });
  return { created, item };
}

async function assertTokenValidation(ctx: Context, item: TokenItem) {
  for (const alias of ['expiryDays', 'validity', 'scopes', 'endpointType', 'endpointId']) {
    const bad = await createToken(ctx, '/api/v1/mcp/tokens', {
      [alias]: alias === 'scopes' ? [] : 1,
    });
    assert.equal(bad.status, 422, alias);
  }
  const badRate = await createToken(ctx, '/api/v1/mcp/tokens', { rateLimit: 601 });
  assert.equal(badRate.status, 422);

  const tools = await ctx.request('GET', `/api/v1/mcp/tokens/${item.id}/tools`);
  assert.equal(tools.status, 200, tools.text);
  assert.equal(tools.json.data.token.prefix, item.prefix);
  assert.ok(Array.isArray(tools.json.data.tools));
  const badProfile = await ctx.request('GET', `/api/v1/mcp/tokens/${item.id}/tools?profile=bogus`);
  assert.equal(badProfile.status, 400);
  assert.equal(badProfile.json.error.code, 'invalid_profile');
}

async function assertTokenRotateRevoke(ctx: Context, created: HttpResult, item: TokenItem) {
  const rotated = await ctx.request('POST', `/api/v1/mcp/tokens/${item.id}/actions/rotate`, {
    body: {},
  });
  assert.equal(rotated.status, 200, rotated.text);
  assert.notEqual(rotated.json.data.plaintext, created.json.data.plaintext);
  assert.equal(rotated.json.data.previousPrefix, item.prefix);

  const revoked = await ctx.request('DELETE', `/api/v1/mcp/tokens/${item.id}`);
  assert.equal(revoked.status, 204);
  const revokedAgain = await ctx.request('DELETE', `/api/v1/mcp/tokens/${item.id}`);
  assert.equal(revokedAgain.status, 204);
  const rotateRevoked = await ctx.request('POST', `/api/v1/mcp/tokens/${item.id}/actions/rotate`, {
    body: {},
  });
  assert.equal(rotateRevoked.status, 400);
  assert.equal(rotateRevoked.json.error.code, 'token_revoked');

  const missing = await ctx.request('DELETE', '/api/v1/mcp/tokens/999');
  assert.equal(missing.status, 404);
  assert.equal(missing.json.error.code, 'token_not_found');
}

test('B5b-AC-03 profiles 与 Token 生命周期：掩码/一次性明文/轮换/吊销', async (t: TestContext) => {
  const ctx = await setup(t);
  await assertProfiles(ctx);
  const { created, item } = await assertTokenCreateAndList(ctx);
  await assertTokenValidation(ctx, item);
  await assertTokenRotateRevoke(ctx, created, item);
});

test('B5b-AC-03 preview/public-url 与旧重复路由 404', async (t: TestContext) => {
  const ctx = await setup(t);
  const preview = await ctx.request('GET', '/api/v1/mcp/preview');
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.json.data.profile, 'readonly');
  assert.ok(preview.json.data.count > 0);
  assert.ok('risk' in preview.json.data.tools[0]);
  const badProfile = await ctx.request('GET', '/api/v1/mcp/preview?profile=bogus');
  assert.equal(badProfile.status, 400);
  assert.equal(badProfile.json.error.code, 'invalid_profile');

  const publicUrl = await ctx.request('GET', '/api/v1/mcp/public-url');
  assert.equal(publicUrl.status, 200);
  assert.deepEqual(Object.keys(publicUrl.json.data).sort(), [
    'baseUrl',
    'configuredInvalid',
    'publicUrlAvailable',
    'urlSource',
    'warning',
  ]);

  for (const [method, url] of [
    ['GET', '/api/v1/mcp/tokens/preview'],
    ['POST', '/api/v1/mcp/tokens/1/revoke'],
    ['GET', '/api/mcp/servers'],
  ]) {
    const response = await ctx.request(method, url, method === 'POST' ? { body: {} } : {});
    assert.equal(response.status, 404, `${method} ${url}`);
    assert.equal(response.json.error.code, 'not_found', `${method} ${url}`);
  }
  // 4.1 起 /deck 前缀整体移除，不再命中管理 API。
  const deck = await ctx.request('GET', '/deck/api/mcp/servers');
  assert.equal(deck.status, 404);
  assert.equal(deck.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(deck.text, 'Not Found');
  for (const url of ['/api/v1/mcp/tokens/abc', '/api/v1/mcp/tokens/0/tools']) {
    const response = await ctx.request('GET', url);
    assert.equal(response.status, 404, url);
  }
});

async function exportQuery(ctx: Context, query: string) {
  return ctx.request('GET', `/api/v1/mcp/export?${query}`);
}

test('B5b-AC-03 export：JSON 无文件名/明文确认/格式与目标校验/Token 占位', async (t: TestContext) => {
  const ctx = await setup(t);
  const plainMissing = await exportQuery(ctx, 'plaintext=true');
  assert.equal(plainMissing.status, 400);
  assert.equal(plainMissing.json.error.code, 'confirmation_required');
  const badFormat = await exportQuery(ctx, 'format=bogus');
  assert.equal(badFormat.status, 400);
  assert.equal(badFormat.json.error.code, 'invalid_format');
  const badTarget = await exportQuery(ctx, 'target=bogus');
  assert.equal(badTarget.status, 400);
  assert.equal(badTarget.json.error.code, 'invalid_target');
  const builtinOnly = await exportQuery(ctx, 'builtinOnly=1');
  assert.equal(builtinOnly.status, 422);
  assert.equal(builtinOnly.json.error.code, 'unknown_query_parameter');
  const negative = await exportQuery(ctx, 'id=-1');
  assert.equal(negative.status, 422);
  const missing = await exportQuery(ctx, 'target=resource&id=999');
  assert.equal(missing.status, 404);

  const created = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: {
      name: 'B5b 导出',
      slug: 'b5b-export',
      transport: 'http',
      url: 'https://upstream.example/mcp',
      headers: [{ key: 'X-Api-Key', value: 'header-sentinel' }],
    },
  });
  assert.equal(created.status, 201, created.text);

  const masked = await exportQuery(ctx, 'format=claude');
  assert.equal(masked.status, 200, masked.text);
  assert.equal(masked.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(masked.headers['content-disposition'], undefined);
  assert.equal(masked.headers['cache-control'], 'no-store');
  assert.equal(masked.text.includes('header-sentinel'), false);
  const exported = masked.json.data;
  assert.ok(exported.variables.length > 0);
  assert.equal(JSON.stringify(exported).includes('sk-'), false);
  assert.equal(JSON.stringify(exported).includes('SUBDECK_MCP_TOKEN'), true);

  const plain = await exportQuery(ctx, 'target=resource&id=0&plaintext=true&confirm=true');
  assert.equal(plain.status, 200, plain.text);
  assert.equal(plain.headers['pragma'], 'no-cache');
  assert.equal(plain.headers['expires'], '0');
  assert.equal(plain.json.data.plaintext, true);
  const upper = await exportQuery(ctx, 'target=agent');
  assert.equal(upper.status, 400);
  const ccswitch = await exportQuery(ctx, 'format=CCSwitch');
  assert.equal(ccswitch.status, 200);
  assert.equal(ccswitch.json.data.format, 'ccswitch');
});

test('W3-1 MCP Token 列表：服务端 q 搜索与分页 total', async (t: TestContext) => {
  const ctx = await setup(t);
  for (const name of ['Alpha Token', 'Beta Token', 'Gamma Token']) {
    const created = await createToken(ctx, '/api/v1/mcp/tokens', { name });
    assert.equal(created.status, 201, created.text);
  }
  const first = await ctx.request('GET', '/api/v1/mcp/tokens?pageSize=2&page=1');
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.pagination.total, 3);
  assert.equal(first.json.data.length, 2);
  const second = await ctx.request('GET', '/api/v1/mcp/tokens?pageSize=2&page=2');
  assert.equal(second.json.data.length, 1);
  assert.equal(second.json.pagination.total, 3);
  const search = await ctx.request('GET', '/api/v1/mcp/tokens?q=beta');
  assert.equal(search.json.pagination.total, 1);
  assert.equal(search.json.data[0].name, 'Beta Token');
  assert.equal(search.json.meta.summary.active, 3);
  const tooLong = await ctx.request('GET', `/api/v1/mcp/tokens?q=${'x'.repeat(101)}`);
  assert.equal(tooLong.status, 422);
});
