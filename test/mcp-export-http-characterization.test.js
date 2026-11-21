import assert from 'node:assert/strict';
import test from 'node:test';
import { startSyntheticInstance } from './helpers/p2cd-instance.js';

/* S4-18 C1 / AC-02：既有管理 route/handler；仅随机回环端口与临时 SQLite。 */
const instance = await startSyntheticInstance({ silent: true });
await instance.login();
const {
  assertCapturesComplete,
  allowLoopbackHttp,
  capture,
  closeWorld,
  redactSecrets,
  registerSecret,
  relation,
  secret,
} = await import('./helpers/s418-mcp.js');
allowLoopbackHttp();
const envSecret = secret('http-env');
const headerSecret = secret('http-header');
let tokenSecret = '';
let tokenHash = '';
let tokenPrefix = '';

async function api(pathname, options = {}) {
  return instance.request(pathname, options);
}

async function json(id, pathname, status, options = {}) {
  const result = await api(pathname, options);
  assert.equal(result.status, status, `${id}: status`);
  assert.ok(result.body, `${id}: json body`);
  assert.equal(result.headers['cache-control'], 'no-store', `${id}: no-store`);
  return result;
}

async function createResource(input) {
  const result = await json('setup/resource', '/api/mcp/servers', 201, {
    method: 'POST',
    body: input,
  });
  return result.body.server;
}

const resource = await createResource({
  name: 's418-http-export',
  transport: 'http',
  url: 'https://s418-http.example.test/mcp',
  env: [{ key: 'API_KEY', value: envSecret }],
  headers: [{ key: 'X-Key', value: headerSecret }],
  directEnabled: true,
});
const aggregation = await json('setup/aggregation', '/api/mcp/aggregations', 201, {
  method: 'POST',
  body: { name: 's418-http-aggregation', enabled: false },
});
const aggregationId = aggregation.body.aggregation.id;

function plaintextProjection(result) {
  return {
    topLevelKeys: Object.keys(result),
    target: result.target,
    id: result.id,
    format: result.format,
    plaintext: result.plaintext,
    serverCount: result.serverCount,
    variables: result.variables,
    warnings: result.warnings,
    notice: result.notice,
    entries: Object.fromEntries(
      Object.entries(result.config.mcpServers).map(([name, entry]) => [name, redactSecrets(entry)]),
    ),
  };
}

function auditRows() {
  return instance.query.all(
    'SELECT id, action, target_id, target_name, detail FROM audit_logs ORDER BY id ASC',
  );
}

function exportCount() {
  return auditRows().filter(({ action }) => action === 'mcp.export').length;
}

test.after(async () => {
  try {
    await instance.dispose();
  } finally {
    closeWorld();
  }
});

test('E1 未登录 401 且既有成功/错误响应始终 no-store', async () => {
  const unauthenticated = await json('http/unauthenticated', '/api/mcp/export', 401, {
    auth: false,
  });
  capture('http/unauthenticated', unauthenticated.body);
  assert.equal(unauthenticated.headers.pragma, undefined, 'E1 unauth pragma');
  assert.equal(unauthenticated.headers.expires, undefined, 'E1 unauth expires');
  const success = await json('http/default', '/api/mcp/export', 200);
  capture('http/default', success.body);
  assert.equal(success.headers.pragma, undefined, 'E1 success pragma');
  assert.equal(success.headers.expires, undefined, 'E1 success expires');
  const error = await json('http/invalid-format', '/api/mcp/export?format=invalid', 400);
  capture('http/invalid-format', error.body);
  assert.equal(error.headers.pragma, undefined, 'E1 error pragma');
  assert.equal(error.headers.expires, undefined, 'E1 error expires');
});

test('E2 builtinOnly=1、format 大小写、纯外部 stdio/网络形状', async () => {
  for (const [id, pathname] of [
    ['builtin-only', '/api/mcp/export?builtinOnly=1'],
    ['format-uppercase', '/api/mcp/export?format=CCSWITCH'],
    ['external', `/api/mcp/export?target=resource&id=${resource.id}`],
    ['empty-aggregation', `/api/mcp/export?target=aggregation&id=${aggregationId}`],
  ]) {
    const result = await json(`http/${id}`, pathname, 200);
    capture(`http/${id}`, result.body);
  }
});

test('E3 非法 target/format/缺失资源与聚合错误形状', async () => {
  for (const [id, pathname, status] of [
    ['invalid-target', '/api/mcp/export?target=unknown', 400],
    ['missing-resource', '/api/mcp/export?target=resource&id=99999', 404],
    ['missing-aggregation', '/api/mcp/export?target=aggregation&id=99999', 404],
  ]) {
    const result = await json(`http/${id}`, pathname, status);
    capture(`http/${id}`, result.body);
    assert.equal(result.headers.pragma, undefined, `${id}: pragma`);
    assert.equal(result.headers.expires, undefined, `${id}: expires`);
  }
});

test('E3 handler 原始 id 负数/小数/非数字先于纯函数拒绝；空 id 保持 undefined', async () => {
  for (const [id, raw] of [
    ['negative', '-1'],
    ['fraction', '1.5'],
    ['text', 'not-a-number'],
  ]) {
    const result = await json(`http/id-${id}`, `/api/mcp/export?target=resource&id=${raw}`, 400);
    capture(`http/id-${id}`, result.body);
  }
  const empty = await json('http/id-empty', '/api/mcp/export?target=resource&id=', 200);
  capture('http/id-empty', empty.body);
});

test('E4 明文未确认拒绝，确认后额外 no-cache 头且只有外部秘密可明文', async () => {
  const before = exportCount();
  const denied = await json(
    'http/plain-unconfirmed',
    `/api/mcp/export?target=resource&id=${resource.id}&plaintext=1`,
    400,
  );
  capture('http/plain-unconfirmed', denied.body);
  assert.equal(exportCount(), before, 'E4 failed export not audited');
  assert.equal(denied.headers.pragma, undefined, 'E4 denied pragma');
  assert.equal(denied.headers.expires, undefined, 'E4 denied expires');
  const plain = await json(
    'http/plain-confirmed',
    `/api/mcp/export?target=resource&id=${resource.id}&plaintext=true&confirm=yes`,
    200,
  );
  assert.equal(plain.headers.pragma, 'no-cache', 'E4 plain pragma');
  assert.equal(plain.headers.expires, '0', 'E4 plain expires');
  capture('http/plain-confirmed', plaintextProjection(plain.body));
  const entry = plain.body.config.mcpServers['s418-http-export'];
  relation('E4 env-plaintext', entry.env.API_KEY === envSecret);
  relation('E4 header-plaintext', entry.headers['X-Key'] === headerSecret);
  relation('E4 no-plaintext-variables', plain.body.variables.length === 0);
  const masked = await json(
    'http/plain-false',
    `/api/mcp/export?target=resource&id=${resource.id}&plaintext=0`,
    200,
  );
  assert.equal(masked.headers.pragma, undefined, 'E4 masked pragma');
  assert.equal(masked.headers.expires, undefined, 'E4 masked expires');
  for (const marker of [envSecret, headerSecret]) {
    relation('E4 masked-no-secret', masked.text.includes(marker) === false);
  }
});

test('E4 经既有 Token API 建合成 Token：内置/聚合/all 即使确认明文也不导出 Token', async () => {
  const created = await json('setup/token', '/api/mcp/servers/0/tokens', 201, {
    method: 'POST',
    body: { name: 's418-http-token', profile: 'readonly' },
  });
  tokenSecret = created.body.token;
  registerSecret(tokenSecret, 'http-builtin-token');
  const tokenRow = instance.query.get(
    'SELECT token_hash, token_prefix FROM mcp_tokens WHERE endpoint_id = 0',
  );
  tokenHash = tokenRow.token_hash;
  tokenPrefix = tokenRow.token_prefix;
  registerSecret(tokenHash, 'http-token-hash');
  registerSecret(tokenPrefix, 'http-token-prefix');
  for (const [id, pathname] of [
    ['builtin', '/api/mcp/export?target=resource&id=0&plaintext=1&confirm=1'],
    ['aggregation', `/api/mcp/export?target=aggregation&id=${aggregationId}&plaintext=1&confirm=1`],
    ['all', '/api/mcp/export?plaintext=1&confirm=1'],
  ]) {
    const result = await json(`http/token-${id}`, pathname, 200);
    capture(`http/token-${id}`, plaintextProjection(result.body));
    for (const marker of [tokenSecret, tokenHash, tokenPrefix]) {
      relation(`E4 token-not-exported-${id}`, result.text.includes(marker) === false);
    }
    const gatewayName = id === 'aggregation' ? 's418-http-aggregation' : 'subdeck';
    relation(
      `E4 gateway-placeholder-${id}`,
      result.body.config.mcpServers[gatewayName].headers.Authorization ===
        'Bearer ${SUBDECK_MCP_TOKEN}',
    );
    relation(
      `E4 builtin-variable-${id}`,
      result.body.variables.some(
        (item) => item.name === 'SUBDECK_MCP_TOKEN' && item.kind === 'builtin',
      ),
    );
  }
});

test('E5 每个成功导出恰新增一条 mcp.export，失败不新增；审计 detail 白名单', async () => {
  const before = exportCount();
  const denied = await json('http/audit-denied', '/api/mcp/export?format=bad', 400);
  capture('http/audit-denied', denied.body);
  assert.equal(exportCount(), before, 'E5 denied no audit');
  const success = await json(
    'http/audit-success',
    `/api/mcp/export?target=resource&id=${resource.id}`,
    200,
  );
  capture('http/audit-success', success.body);
  assert.equal(exportCount(), before + 1, 'E5 one success audit');
  const latest = auditRows()
    .filter(({ action }) => action === 'mcp.export')
    .at(-1);
  assert.equal(latest.target_name, 'resource', 'E5 target name');
  const detail = JSON.parse(latest.detail);
  assert.deepEqual(
    detail,
    {
      target: 'resource',
      id: String(resource.id),
      format: 'claude',
      plaintext: false,
      servers: 1,
      baseUrlSource: 'request',
    },
    'E5 exact audit detail',
  );
  capture('http/audit-latest', detail);
  const plain = await json(
    'http/audit-plain-success',
    `/api/mcp/export?target=aggregation&id=${aggregationId}&plaintext=1&confirm=1`,
    200,
  );
  capture('http/audit-plain-success', plaintextProjection(plain.body));
  assert.equal(exportCount(), before + 2, 'E5 plain one success audit');
  const plainLatest = auditRows()
    .filter(({ action }) => action === 'mcp.export')
    .at(-1);
  assert.equal(plainLatest.target_name, 'aggregation', 'E5 plain target name');
  capture('http/audit-plain-latest', JSON.parse(plainLatest.detail));
});

test('E5 全部审计与审计列表响应不含导出正文、秘密、Token/hash/prefix', async () => {
  const rows = auditRows();
  for (const row of rows.filter(({ action }) => action === 'mcp.export')) {
    const detail = JSON.parse(row.detail);
    assert.deepEqual(
      Object.keys(detail).sort(),
      ['baseUrlSource', 'format', 'id', 'plaintext', 'servers', 'target'],
      'E5 audit keys',
    );
    for (const forbidden of ['config', 'content', 'variables', 'notice', 'url', 'env', 'headers']) {
      relation('E5 audit-no-export-body', !Object.hasOwn(detail, forbidden));
    }
  }
  const auditResponse = await json(
    'http/audit-list',
    '/api/logs/audit?q=mcp.export&pageSize=100',
    200,
  );
  for (const marker of [envSecret, headerSecret, tokenSecret, tokenHash, tokenPrefix]) {
    for (const row of rows.filter(({ action }) => action === 'mcp.export')) {
      relation('E5 db-audit-redacted', row.detail.includes(marker) === false);
    }
    relation('E5 api-audit-redacted', auditResponse.text.includes(marker) === false);
  }
  assert.ok(redactSecrets({ audit: true }).audit);
});

test('AC-02 HTTP 安全快照 ID 与 fixture 一一对应', () => {
  assertCapturesComplete('http/');
});
