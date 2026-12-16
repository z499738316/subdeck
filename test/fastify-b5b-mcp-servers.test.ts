import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB5b, createB5bApp, startMcpStub } from './helpers/b5b-app.ts';
import type { RuntimeServices } from '../src/composition/runtime-services.js';

type B5bContext = Awaited<ReturnType<typeof createB5bApp>>;
type Stub = Awaited<ReturnType<typeof startMcpStub>>;
type HttpResult = Awaited<ReturnType<B5bContext['request']>>;
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  origin?: string | null;
};
type Context = Omit<B5bContext, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};
type SetupOptions = {
  stub?: Parameters<typeof startMcpStub>[0];
  app?: Parameters<typeof createB5bApp>[0];
};

// 批次 10j：单行查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(db: Context['db'], sql: string, ...params: Array<string | number>) {
  const row = db.prepare(sql).get(...params);
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

// 批次 10j：app.services 在多入口 seam 交集下退化为 never，边界收窄到组合根 RuntimeServices。
function requireServices(context: Context): RuntimeServices {
  assert.ok(context.app.services, 'services 未装配');
  return context.app.services as RuntimeServices;
}

async function setup(t: TestContext, options: SetupOptions = {}) {
  const stub = await startMcpStub(options.stub);
  const ctx = (await createB5bApp({ withAdmin: true, ...options.app })) as Context;
  t.after(async () => {
    await closeB5b(ctx);
    await stub.close();
  });
  return { ctx, stub };
}

async function createServer(ctx: Context, stub: Stub, extra: Record<string, unknown> = {}) {
  const created = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: {
      name: 'B5b 资源',
      transport: 'http',
      url: stub.url,
      allowPrivate: true,
      directEnabled: true,
      timeout: 10,
      ...extra,
    },
  });
  assert.equal(created.status, 201, created.text);
  return created.json.data.server;
}

async function enableAllTools(ctx: Context, serverId: number): Promise<string[]> {
  const tools = await ctx.request('GET', `/api/v1/mcp/servers/${serverId}/tools`);
  assert.equal(tools.status, 200, tools.text);
  const names: string[] = tools.json.data.tools.map((tool: { name: string }) => tool.name);
  const saved = await ctx.request('PUT', `/api/v1/mcp/servers/${serverId}/tools`, {
    body: { tools: Object.fromEntries(names.map((name: string) => [name, true])) },
  });
  assert.equal(saved.status, 200, saved.text);
  return names;
}

function json(result: HttpResult) {
  return result.json;
}

test('B5b-AC-01 servers 列表：内置置顶、空集合分页、未知 query 422', async (t: TestContext) => {
  const { ctx } = await setup(t);
  const empty = await ctx.request('GET', '/api/v1/mcp/servers');
  assert.equal(empty.status, 200, empty.text);
  const body = json(empty);
  assert.deepEqual(body.data, [], 'data 只含外部项');
  assert.equal(body.meta.builtin.id, 0);
  assert.equal(body.meta.builtin.builtin, true);
  assert.deepEqual(body.pagination, {
    page: 1,
    pageSize: 50,
    total: 0,
    totalPages: 1,
    hasMore: false,
  });
  assert.equal(body.meta.builtinCount, 1);
  assert.equal(body.meta.serverCount, 0);
  assert.equal(typeof body.meta.baseUrl, 'string');
  for (const query of ['limit=1', 'page=0', 'pageSize=201', 'foo=1']) {
    const limited = await ctx.request('GET', `/api/v1/mcp/servers?${query}`);
    assert.equal(limited.status, 422, query);
  }
  const deck = await ctx.request('GET', '/deck/api/v1/mcp/servers');
  assert.equal(deck.status, 404, deck.text);
  assert.equal(deck.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(deck.text, 'Not Found');
});

test('B5b-AC-01 servers CRUD：201+Location/204/409/422/非数字 404', async (t: TestContext) => {
  const { ctx, stub } = await setup(t);
  const server = await createServer(ctx, stub, { slug: 'b5b-srv' });
  assert.equal(server.slug, 'b5b-srv');
  assert.equal(Object.hasOwn(server, 'config_cipher'), false);
  assert.equal(server.envCount, 0);

  const created = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: { name: 'B5b 资源 2', transport: 'http', url: stub.url, allowPrivate: true },
  });
  assert.equal(created.status, 201);
  assert.match(created.headers.location, /^\/api\/v1\/mcp\/servers\/\d+$/);

  const dup = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: { name: 'dup', transport: 'http', url: stub.url, allowPrivate: true, slug: 'b5b-srv' },
  });
  assert.equal(dup.status, 409);
  assert.equal(json(dup).error.code, 'slug_conflict');

  const unknown = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: { name: 'x', transport: 'http', url: stub.url, bogus: true },
  });
  assert.equal(unknown.status, 422);

  const boolString = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: { name: 'x', transport: 'http', url: stub.url, allowPrivate: 'false' },
  });
  assert.equal(boolString.status, 422);

  const got = await ctx.request('GET', `/api/v1/mcp/servers/${server.id}`);
  assert.equal(got.status, 200);
  assert.equal(json(got).data.server.id, server.id);
  const updated = await ctx.request('PUT', `/api/v1/mcp/servers/${server.id}`, {
    body: { name: 'B5b 改名' },
  });
  assert.equal(updated.status, 200);
  assert.equal(json(updated).data.server.name, 'B5b 改名');

  for (const url of ['/api/v1/mcp/servers/abc', '/api/v1/mcp/servers/-1']) {
    const missing = await ctx.request('GET', url);
    assert.equal(missing.status, 404, url);
    assert.equal(json(missing).error.code, 'not_found', url);
  }
  const deleted = await ctx.request('DELETE', `/api/v1/mcp/servers/${server.id}`);
  assert.equal(deleted.status, 204);
  assert.equal(deleted.text, '');
  const missing = await ctx.request('GET', `/api/v1/mcp/servers/${server.id}`);
  assert.equal(missing.status, 404);
});

test('B5b-AC-01 内置 id=0：读取、启停、锁定、checks', async (t: TestContext) => {
  const { ctx } = await setup(t);
  const builtin = await ctx.request('GET', '/api/v1/mcp/servers/0');
  assert.equal(builtin.status, 200);
  assert.equal(json(builtin).data.server.slug, 'subdeck');

  const empty = await ctx.request('PUT', '/api/v1/mcp/servers/0', { body: {} });
  assert.equal(empty.status, 400);
  assert.equal(json(empty).error.code, 'builtin_locked');
  const extra = await ctx.request('PUT', '/api/v1/mcp/servers/0', { body: { name: 'x' } });
  assert.equal(extra.status, 400);
  assert.equal(json(extra).error.code, 'builtin_locked');

  const off = await ctx.request('PUT', '/api/v1/mcp/servers/0', { body: { enabled: false } });
  assert.equal(off.status, 200);
  assert.equal(json(off).data.server.enabled, false);
  const on = await ctx.request('PUT', '/api/v1/mcp/servers/0', { body: { enabled: true } });
  assert.equal(on.status, 200);
  assert.equal(json(on).data.server.enabled, true);

  const del = await ctx.request('DELETE', '/api/v1/mcp/servers/0');
  assert.equal(del.status, 400);
  assert.equal(json(del).error.code, 'builtin_locked');
  const testCall = await ctx.request('POST', '/api/v1/mcp/servers/0/actions/test-call', {
    body: { tool: 'fetch_url', arguments: {} },
  });
  assert.equal(testCall.status, 400);
  assert.equal(json(testCall).error.code, 'builtin_not_supported');

  const check = await ctx.request('POST', '/api/v1/mcp/servers/0/actions/check', { body: {} });
  assert.equal(check.status, 200);
  assert.equal(json(check).data.result.status, 'on');
  const tools = await ctx.request('GET', '/api/v1/mcp/servers/0/tools');
  assert.equal(tools.status, 200);
  assert.ok(json(tools).data.tools.length > 0);
  const tokens = await ctx.request('GET', '/api/v1/mcp/servers/0/tokens');
  assert.equal(tokens.status, 200);
});

test('B5b-AC-01 工具开关与检查：新工具默认关闭、PUT 生效、check 失败仍 200', async (t: TestContext) => {
  const { ctx, stub } = await setup(t);
  const server = await createServer(ctx, stub);
  const before = await ctx.request('GET', `/api/v1/mcp/servers/${server.id}/tools`);
  assert.equal(before.status, 200);
  assert.equal(json(before).data.toolCount, 6);
  for (const tool of json(before).data.tools) assert.equal(tool.enabled, false);

  const names = await enableAllTools(ctx, server.id);
  const after = await ctx.request('GET', `/api/v1/mcp/servers/${server.id}/tools`);
  assert.equal(json(after).data.enabledCount, names.length);

  const checked = await ctx.request('POST', `/api/v1/mcp/servers/${server.id}/actions/check`, {
    body: {},
  });
  assert.equal(checked.status, 200);
  assert.equal(json(checked).data.result.status, 'on');

  const broken = await createServer(ctx, stub, {
    name: 'B5b 断开',
    url: 'http://127.0.0.1:1/mcp',
  });
  const failed = await ctx.request('POST', `/api/v1/mcp/servers/${broken.id}/actions/check`, {
    body: {},
  });
  assert.equal(failed.status, 200, failed.text);
  assert.ok(['bad', 'warn'].includes(json(failed).data.result.status));
});

test('B5b-AC-01 test-call：确认/未知工具/超时/256KiB/脱敏审计', async (t: TestContext) => {
  const { ctx, stub } = await setup(t, { stub: { callDelayMs: 1200 } });
  const server = await createServer(ctx, stub);
  const names = await enableAllTools(ctx, server.id);
  assert.ok(names.length > 0);

  const needsConfirm = await ctx.request(
    'POST',
    `/api/v1/mcp/servers/${server.id}/actions/test-call`,
    { body: { tool: names[0], arguments: {} } },
  );
  assert.equal(needsConfirm.status, 400);
  assert.equal(json(needsConfirm).error.code, 'confirmation_required');

  const unknown = await ctx.request('POST', `/api/v1/mcp/servers/${server.id}/actions/test-call`, {
    body: { tool: 'missing-tool', arguments: {} },
  });
  assert.equal(unknown.status, 400);
  assert.equal(json(unknown).error.code, 'tool_not_found');

  const timeout = await ctx.request('POST', `/api/v1/mcp/servers/${server.id}/actions/test-call`, {
    body: { tool: names[0], arguments: {}, confirm: true, timeoutMs: 1 },
  });
  assert.equal(timeout.status, 200, timeout.text);
  assert.equal(json(timeout).data.ok, false);
  assert.equal(json(timeout).data.errorCode, 'timeout');

  const big = await ctx.request('POST', `/api/v1/mcp/servers/${server.id}/actions/test-call`, {
    body: { tool: names[0], arguments: { pad: 'x'.repeat(256 * 1024 + 10) }, confirm: true },
  });
  assert.equal(big.status, 413, big.text);

  const missing = await ctx.request('POST', '/api/v1/mcp/servers/999/actions/test-call', {
    body: { tool: 'x' },
  });
  assert.equal(missing.status, 404);

  const audit = ctx.db
    .prepare("SELECT * FROM audit_logs WHERE action = 'mcp.test_call' ORDER BY id DESC LIMIT 1")
    .get() as { detail: string };
  assert.ok(audit, '应有 mcp.test_call 审计');
  assert.equal(audit.detail.includes('x'.repeat(64)), false);
  const detail = JSON.parse(audit.detail);
  assert.deepEqual(
    Object.keys(detail).sort(),
    ['argumentKeys', 'durationMs', 'errorCode', 'serverId', 'status', 'tool', 'truncated'].sort(),
  );
});

test('B5b-AC-01 管理面 CSRF 与写/读限流：403/429 + Retry-After', async (t: TestContext) => {
  const { ctx, stub } = await setup(t);
  const server = await createServer(ctx, stub);
  const csrf = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: { name: 'evil', transport: 'http', url: stub.url },
    origin: 'https://evil.example',
  });
  assert.equal(csrf.status, 403);
  assert.equal(json(csrf).error.code, 'csrf_origin_mismatch');
  assert.equal(
    requireRow(ctx.db, "SELECT COUNT(*) AS n FROM mcp_servers WHERE name = 'evil'").n,
    0,
  );

  for (let index = 0; index < 30; index += 1) {
    const ok = await ctx.request('PUT', `/api/v1/mcp/servers/${server.id}`, {
      body: { name: `rename-${index}` },
    });
    assert.equal(ok.status, 200, ok.text);
  }
  const limited = await ctx.request('PUT', `/api/v1/mcp/servers/${server.id}`, {
    body: { name: 'overflow' },
  });
  assert.equal(limited.status, 429);
  assert.equal(json(limited).error.code, 'rate_limited');
  assert.match(String(limited.headers['retry-after']), /^\d+$/);
  const row = requireRow(ctx.db, 'SELECT name FROM mcp_servers WHERE id = ?', server.id);
  assert.equal(row.name, 'rename-29');
});

test('B5b-AC-07 审计 detail 白名单：创建/更新不含上游 host/URL/凭据', async (t: TestContext) => {
  const { ctx } = await setup(t);
  const created = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: {
      name: 'detail-audit',
      slug: 'detail-audit',
      transport: 'http',
      url: 'http://192.0.2.7:7777/mcp',
      allowPrivate: true,
      headers: [{ key: 'X-Key', value: 'header-sentinel' }],
    },
  });
  assert.equal(created.status, 201, created.text);
  const createRow = ctx.db
    .prepare("SELECT detail FROM audit_logs WHERE action = 'mcp.create' ORDER BY id DESC LIMIT 1")
    .get() as { detail: string };
  assert.deepEqual(Object.keys(JSON.parse(createRow.detail)).sort(), [
    'directEnabled',
    'envCount',
    'headerCount',
    'transport',
  ]);
  for (const canary of ['192.0.2.7', '7777', 'header-sentinel']) {
    assert.equal(createRow.detail.includes(canary), false, canary);
  }

  const id = created.json.data.server.id;
  const updated = await ctx.request('PUT', `/api/v1/mcp/servers/${id}`, {
    body: { name: 'detail-audit-2' },
  });
  assert.equal(updated.status, 200, updated.text);
  const updateRow = ctx.db
    .prepare("SELECT detail FROM audit_logs WHERE action = 'mcp.update' ORDER BY id DESC LIMIT 1")
    .get() as { detail: string };
  assert.deepEqual(Object.keys(JSON.parse(updateRow.detail)).sort(), [
    'directEnabled',
    'enabled',
    'envCount',
    'headerCount',
    'slug',
    'slugChanged',
    'transport',
  ]);
  for (const canary of ['192.0.2.7', '7777']) {
    assert.equal(updateRow.detail.includes(canary), false, canary);
  }
});

test('B5b-AC-07 lastError 输出脱敏：裸 host/IP/authorization/api_key canary 0 命中', async (t: TestContext) => {
  const { ctx, stub } = await setup(t);
  const server = await createServer(ctx, stub);
  const canary =
    'refused 192.0.2.5:3000 internal-host authorization: token CANARY_AUTH api_key=CANARY_KEY';
  ctx.db
    .prepare('UPDATE mcp_servers SET last_error = ?, last_error_code = ? WHERE id = ?')
    .run(canary, 'bad', server.id);
  const got = await ctx.request('GET', `/api/v1/mcp/servers/${server.id}`);
  assert.equal(got.status, 200, got.text);
  const list = await ctx.request('GET', '/api/v1/mcp/servers');
  assert.equal(list.status, 200, list.text);
  for (const value of ['192.0.2.5', 'internal-host', 'CANARY_AUTH', 'CANARY_KEY']) {
    assert.equal(got.text.includes(value), false, `detail:${value}`);
    assert.equal(list.text.includes(value), false, `list:${value}`);
  }
  assert.match(got.text, /\[host\]|\[ip\]/);
});

test('B5b-AC-07 删除资源前解密失败：503 且资源/Token/SSE 不变', async (t: TestContext) => {
  const { ctx, stub } = await setup(t);
  const server = await createServer(ctx, stub);
  const token = await ctx.request('POST', `/api/v1/mcp/servers/${server.id}/tokens`, {
    body: { name: 'delete-guard' },
  });
  assert.equal(token.status, 201, token.text);
  const base = await ctx.listen();
  const stream = await fetch(`${base}/mcp/s/${server.slug}`, {
    headers: { authorization: `Bearer ${token.json.data.plaintext}` },
  });
  assert.equal(stream.status, 200);
  assert.ok(stream.body, '缺少 SSE 响应体');
  const reader = stream.body.getReader();
  await reader.read();
  assert.equal(requireServices(ctx).b5b.gateway.streamCount(), 1);

  ctx.db
    .prepare('UPDATE mcp_servers SET config_cipher = ? WHERE id = ?')
    .run('corrupt-cipher', server.id);
  const deleted = await ctx.request('DELETE', `/api/v1/mcp/servers/${server.id}`);
  assert.equal(deleted.status, 503, deleted.text);
  assert.equal(deleted.json.error.code, 'unavailable');
  assert.equal(
    requireRow(ctx.db, 'SELECT COUNT(*) AS n FROM mcp_servers WHERE id = ?', server.id).n,
    1,
  );
  const tokenRow = requireRow(
    ctx.db,
    'SELECT revoked_at, enabled FROM mcp_tokens WHERE id = ?',
    Number(token.json.data.item.id),
  );
  assert.equal(tokenRow.revoked_at, null);
  assert.equal(tokenRow.enabled, 1);
  assert.equal(requireServices(ctx).b5b.gateway.streamCount(), 1);
  const auditCount = requireRow(
    ctx.db,
    "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'mcp.delete'",
  ).n;
  assert.equal(auditCount, 0);
  await reader.cancel();
});

test('B5b-AC-07 缺 secret.key 删除资源：503 且数据不变、不生成 key', async (t: TestContext) => {
  const ctx = await createB5bApp({
    withSecretKey: false,
    withAdmin: true,
    internalErrorSink: () => {},
  });
  t.after(() => closeB5b(ctx));
  const now = new Date().toISOString();
  const info = ctx.db
    .prepare(
      `INSERT INTO mcp_servers
        (name, slug, transport, config_cipher, host, enabled, direct_enabled, builtin, locked,
         last_check_status, last_check_at, last_error, created_at, updated_at)
       VALUES ('no-key-row', 'no-key-row', 'http', 'cipher', '', 1, 0, 0, 0,
               'unknown', NULL, '', ?, ?)`,
    )
    .run(now, now);
  const deleted = await ctx.request('DELETE', `/api/v1/mcp/servers/${info.lastInsertRowid}`);
  assert.equal(deleted.status, 503, deleted.text);
  assert.equal(deleted.json.error.code, 'unavailable');
  assert.equal(
    requireRow(ctx.db, 'SELECT COUNT(*) AS n FROM mcp_servers').n,
    1,
    '失败后资源行必须保留',
  );
  assert.equal(fs.existsSync(path.join(ctx.dir, 'secret.key')), false);
});

test('W3-1 MCP servers 列表：q 搜索、pagination.total 与 meta.stats', async (t: TestContext) => {
  const { ctx, stub } = await setup(t);
  await createServer(ctx, stub, { name: 'Alpha MCP', slug: 'alpha-mcp' });
  await createServer(ctx, stub, { name: 'Beta MCP', slug: 'beta-mcp', enabled: false });
  await createServer(ctx, stub, { name: 'Gamma MCP', slug: 'gamma-mcp' });
  const all = await ctx.request('GET', '/api/v1/mcp/servers?pageSize=2');
  assert.equal(all.status, 200, all.text);
  assert.equal(all.json.data.length, 2);
  assert.equal(all.json.pagination.total, 3);
  assert.equal(all.json.meta.serverCount, 3);
  assert.equal(all.json.meta.stats.total, 4);
  assert.equal(all.json.meta.stats.builtin, 1);
  assert.equal(all.json.meta.stats.enabled, 3);
  assert.equal(all.json.meta.stats.tools >= 0, true);
  const search = await ctx.request('GET', '/api/v1/mcp/servers?q=beta');
  assert.equal(search.status, 200, search.text);
  assert.deepEqual(
    search.json.data.map((item: { slug: string }) => item.slug),
    ['beta-mcp'],
  );
  assert.equal(search.json.pagination.total, 1);
  assert.equal((await ctx.request('GET', '/api/v1/mcp/servers?q=' + 'x'.repeat(101))).status, 422);
});
