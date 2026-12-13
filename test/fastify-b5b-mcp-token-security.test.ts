import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB5b, createB5bApp, rpc, startMcpStub } from './helpers/b5b-app.ts';

type RpcSeam = (
  base: string,
  pathName: string,
  payload: unknown,
  options?: RpcOptions,
) => ReturnType<typeof rpc>;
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
type RpcOptions = { token?: string; headers?: Record<string, string>; method?: string };

// 批次 10j：单行查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(db: Context['db'], sql: string, ...params: Array<string | number>) {
  const row = db.prepare(sql).get(...params);
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

async function setup(t: TestContext) {
  const stub = await startMcpStub();
  const ctx = (await createB5bApp({ withAdmin: true })) as Context;
  t.after(async () => {
    await closeB5b(ctx);
    await stub.close();
  });
  return { ctx, stub };
}

async function createServerWithSecrets(ctx: Context) {
  const created = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: {
      name: 'Secret 资源',
      slug: 'secret-res',
      transport: 'http',
      url: 'https://upstream.example/mcp',
      headers: [{ key: 'X-Api-Key', value: 'header-sentinel-value' }],
      env: [{ key: 'API_TOKEN', value: 'env-sentinel-value' }],
    },
  });
  assert.equal(created.status, 201, created.text);
  return created.json.data.server;
}

function hasControlChar(value: unknown) {
  return [...String(value)].some((ch) => ch < ' ' || ch === '\u007f');
}

function auditText(ctx: Context) {
  return JSON.stringify(
    ctx.db.prepare('SELECT action, target_name, detail FROM audit_logs ORDER BY id').all(),
  );
}

test('B5b-AC-07 Token 明文一次性、列表/审计/导出零明文与零哈希', async (t: TestContext) => {
  const { ctx } = await setup(t);
  const server = await createServerWithSecrets(ctx);
  const created = await ctx.request('POST', `/api/v1/mcp/servers/${server.id}/tokens`, {
    body: { name: 'secret-token', rateLimit: 60 },
  });
  assert.equal(created.status, 201, created.text);
  const plaintext = created.json.data.plaintext;
  assert.match(plaintext, /^sk-[A-Za-z0-9]{48}$/);
  const item = created.json.data.item;
  const hash = createHash('sha256').update(plaintext).digest('hex');

  const list = await ctx.request('GET', `/api/v1/mcp/servers/${server.id}/tokens`);
  assert.equal(list.status, 200, list.text);
  assert.equal(list.text.includes(plaintext), false);
  assert.equal(list.text.includes(hash), false);
  assert.equal(list.text.includes('config_cipher'), false);
  assert.equal(list.text.includes('header-sentinel-value'), false);
  assert.equal(list.text.includes('env-sentinel-value'), false);

  const detail = await ctx.request('GET', `/api/v1/mcp/servers/${server.id}`);
  assert.equal(detail.text.includes('config_cipher'), false);
  assert.equal(detail.text.includes('header-sentinel-value'), false);
  assert.equal(detail.text.includes('env-sentinel-value'), false);

  const maskedExport = await ctx.request('GET', '/api/v1/mcp/export');
  assert.equal(maskedExport.text.includes('header-sentinel-value'), false);
  assert.equal(maskedExport.text.includes('env-sentinel-value'), false);
  const plainExport = await ctx.request(
    'GET',
    '/api/v1/mcp/export?target=resource&id=' + server.id + '&plaintext=true&confirm=true',
  );
  assert.equal(plainExport.status, 200, plainExport.text);
  assert.equal(plainExport.json.data.plaintext, true);
  assert.equal(plainExport.text.includes(plaintext), false);
  assert.equal(plainExport.text.includes('SUBDECK_MCP_TOKEN'), true);

  const rotated = await ctx.request('POST', `/api/v1/mcp/tokens/${item.id}/actions/rotate`, {
    body: {},
  });
  assert.equal(rotated.status, 200, rotated.text);
  const newPlain = rotated.json.data.plaintext;
  const audits = auditText(ctx);
  for (const secret of [plaintext, newPlain, hash, 'header-sentinel-value', 'env-sentinel-value']) {
    assert.equal(audits.includes(secret), false);
  }
  assert.equal(rotated.json.data.item.expiresAt, item.expiresAt);
});

test('B5b-AC-07 旧 sdk_ Token 仍可认证；轮换后旧值 401、只改目标行', async (t: TestContext) => {
  const { ctx } = await setup(t);
  const base = await ctx.listen();
  const legacyPlain = 'sdk_legacy_token_b5b';
  const legacyHash = createHash('sha256').update(legacyPlain).digest('hex');
  const created = await ctx.request('POST', '/api/v1/mcp/tokens', {
    body: { name: 'legacy-holder', rateLimit: 60 },
  });
  assert.equal(created.status, 201);
  ctx.db
    .prepare(
      `INSERT INTO mcp_tokens
        (name, endpoint_type, endpoint_id, profile, token_hash, token_prefix, scopes,
         tool_scope, rate_limit, enabled, created_at)
       VALUES ('legacy', 'resource', 0, 'readonly', ?, ?, 'read', '[]', 60, 1, ?)`,
    )
    .run(legacyHash, legacyPlain.slice(0, 12), new Date().toISOString());
  const legacyPing = await (rpc as RpcSeam)(
    base,
    '/mcp',
    { jsonrpc: '2.0', id: 1, method: 'ping' },
    {
      token: legacyPlain,
    },
  );
  assert.equal(legacyPing.response.status, 200, legacyPing.text);

  const target = created.json.data.item;
  const plain = created.json.data.plaintext;
  const rotated = await ctx.request('POST', `/api/v1/mcp/tokens/${target.id}/actions/rotate`, {
    body: {},
  });
  assert.equal(rotated.status, 200);
  const oldValue = await (rpc as RpcSeam)(
    base,
    '/mcp',
    { jsonrpc: '2.0', id: 1, method: 'ping' },
    {
      token: plain,
    },
  );
  assert.equal(oldValue.response.status, 401);
  const newValue = await (rpc as RpcSeam)(
    base,
    '/mcp',
    { jsonrpc: '2.0', id: 1, method: 'ping' },
    {
      token: rotated.json.data.plaintext,
    },
  );
  assert.equal(newValue.response.status, 200, newValue.text);
  const other = requireRow(ctx.db, 'SELECT token_hash FROM mcp_tokens WHERE name = ?', 'legacy');
  assert.equal(other.token_hash, legacyHash);
});

test('B5b-AC-07 删除端点撤销其全部 Token 并关流', async (t: TestContext) => {
  const { ctx, stub } = await setup(t);
  const created = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: {
      name: '撤销资源',
      slug: 'revoke-res',
      transport: 'http',
      url: stub.url,
      allowPrivate: true,
      directEnabled: true,
    },
  });
  assert.equal(created.status, 201);
  const server = created.json.data.server;
  const token = await ctx.request('POST', `/api/v1/mcp/servers/${server.id}/tokens`, {
    body: { name: 'to-revoke' },
  });
  assert.equal(token.status, 201);
  const base = await ctx.listen();
  const stream = await fetch(`${base}/mcp/s/${server.slug}`, {
    headers: { authorization: `Bearer ${token.json.data.plaintext}` },
  });
  assert.equal(stream.status, 200);
  assert.ok(stream.body, '缺少 SSE 响应体');
  const reader = stream.body.getReader();
  await reader.read();
  const deleted = await ctx.request('DELETE', `/api/v1/mcp/servers/${server.id}`);
  assert.equal(deleted.status, 204, deleted.text);
  let text = '';
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    text += new TextDecoder().decode(chunk.value);
  }
  assert.match(text, /endpoint_deleted/);
  const row = requireRow(
    ctx.db,
    'SELECT revoked_at, enabled FROM mcp_tokens WHERE id = ?',
    Number(token.json.data.item.id),
  );
  assert.ok(row.revoked_at);
  assert.equal(row.enabled, 0);
  const ping = await (rpc as RpcSeam)(
    base,
    '/mcp',
    { jsonrpc: '2.0', id: 1, method: 'ping' },
    {
      token: token.json.data.plaintext,
    },
  );
  assert.equal(ping.response.status, 401);
});

test('B5b-AC-07 审计 targetName 剥控制字符、detail 只含键名不含参数值', async (t: TestContext) => {
  const { ctx } = await setup(t);
  const created = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: {
      name: 'evil\u0000name\u001f',
      transport: 'http',
      url: 'https://upstream.example/mcp',
      headers: [{ key: 'X-Key', value: 'value-sentinel' }],
    },
  });
  assert.equal(created.status, 201, created.text);
  const row = requireRow(
    ctx.db,
    "SELECT target_name FROM audit_logs WHERE action = 'mcp.create' ORDER BY id DESC LIMIT 1",
  );
  const targetName = String(row.target_name);
  assert.equal(hasControlChar(targetName), false);
  assert.equal(targetName.length <= 100, true);
  const detail = String(
    requireRow(
      ctx.db,
      "SELECT detail FROM audit_logs WHERE action = 'mcp.create' ORDER BY id DESC LIMIT 1",
    ).detail,
  );
  assert.equal(detail.includes('value-sentinel'), false);
});
