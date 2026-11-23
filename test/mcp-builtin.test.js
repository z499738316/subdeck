import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-builtin-'));
process.env.DATA_DIR = dataDir;
process.env.ADMIN_PASSWORD = '';

const mcpServer = await import('../src/mcp-server.js');
const tokens = await import('../src/mcp-tokens.js');
const gateway = await import('../src/mcp-gateway.js');
const publicUrl = await import('../src/infra/public-url.js');
const { db } = await import('../src/db.js');

test.before(() => {
  mcpServer.ensureMcpProfiles();
});

test.beforeEach(() => {
  mcpServer.resetMcpToolPrefs();
  gateway.resetMcpRateLimits();
});

test.after(() => {
  gateway.closeAllMcpStreams();
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/* ----------------------- 内置 Profile / 工具开关 ----------------------- */

test('Profile 与工具统计：26 总工具 / 22 可暴露 / 12 只读 / 21 可用，均由代码派生', () => {
  const profiles = mcpServer.listMcpProfiles();
  assert.deepEqual(
    profiles.map((item) => item.key),
    ['readonly', 'builder', 'full', 'admin']
  );
  assert.ok(profiles.every((item) => item.available === true));

  const config = mcpServer.getMcpToolConfigForClient();
  assert.equal(config.totalToolCount, 26);
  assert.equal(config.exposedToolCount, 22);
  assert.equal(config.readonlyToolCount, 12);
  assert.equal(config.availableToolCount, 21);
  assert.deepEqual(
    config.categories.map((item) => item.id),
    ['resource', 'content', 'check', 'subscription', 'ai', 'system', 'admin']
  );
  assert.equal(config.categories.find((item) => item.id === 'admin').triState, 'off');
  assert.ok(config.tools.every((tool) => tool.settingsHash !== undefined));

  const readonly = mcpServer.getEffectiveTools({ profile: 'readonly' });
  assert.ok(readonly.length > 0);
  assert.ok(readonly.every((tool) => tool.risk === 'read'));
  const full = mcpServer.getEffectiveTools({ profile: 'full' });
  assert.equal(full.length, 21);
  assert.ok(full.every((tool) => tool.mcpExposed && tool.risk !== 'write'));
  assert.equal(full.some((tool) => tool.name.startsWith('propose_')), false);
  // 未配置搜索 Provider：web_search 不在可用列表，配置行给出原因。
  assert.equal(full.some((tool) => tool.name === 'web_search'), false);
  const searchRow = config.tools.find((tool) => tool.name === 'web_search');
  assert.equal(searchRow.available, false);
  assert.match(searchRow.unavailableReason, /未配置搜索 Provider/);
});

test('两级开关：分类关闭覆盖工具开，重新打开恢复工具状态；未知工具/写工具拒绝', () => {
  const changed = mcpServer.updateMcpToolPrefs({
    categories: { resource: false },
    tools: { list_resources: true },
  });
  assert.equal(changed.changed, 2);
  assert.deepEqual(changed.categories, ['resource']);

  let config = mcpServer.getMcpToolConfigForClient();
  assert.equal(config.tools.find((tool) => tool.name === 'list_resources').enabled, false);
  assert.equal(config.categories.find((item) => item.id === 'resource').triState, 'off');
  assert.equal(
    mcpServer.getEffectiveTools({ profile: 'full' }).some((tool) => tool.name === 'list_resources'),
    false
  );

  mcpServer.updateMcpToolPrefs({ categories: { resource: true } });
  config = mcpServer.getMcpToolConfigForClient();
  assert.equal(config.tools.find((tool) => tool.name === 'list_resources').enabled, true);
  assert.equal(config.categories.find((item) => item.id === 'resource').triState, 'on');

  assert.throws(
    () => mcpServer.updateMcpToolPrefs({ tools: { propose_create_resource: false } }),
    /未知工具/
  );
  assert.throws(
    () => mcpServer.updateMcpToolPrefs({ tools: { not_exists: false } }),
    /未知工具/
  );

  const reset = mcpServer.resetMcpToolPrefs();
  assert.equal(reset.effectiveCount, mcpServer.getEffectiveTools({ profile: 'full' }).length);
});

test('内置工具状态：未知工具返回 null，禁用原因区分 endpoint_switch / profile / token_scope', () => {
  assert.equal(mcpServer.getBuiltinToolState('not_exists', { profile: 'readonly' }), null);

  mcpServer.updateMcpToolPrefs({ tools: { list_resources: false } });
  const disabled = mcpServer.getBuiltinToolState('list_resources', { profile: 'full' });
  assert.equal(disabled.reason, 'endpoint_switch');
  mcpServer.resetMcpToolPrefs();

  const byProfile = mcpServer.getBuiltinToolState('fetch_url', { profile: 'readonly' });
  assert.equal(byProfile.reason, 'profile');
  const byScope = mcpServer.getBuiltinToolState('list_resources', {
    profile: 'full',
    toolScope: ['get_resource'],
  });
  assert.equal(byScope.reason, 'token_scope');
  assert.equal(mcpServer.getBuiltinToolState('list_resources', { profile: 'full' }).reason, '');
});

test('内置虚拟服务：id=0、builtin/locked、slug=subdeck、可直接启用；停用只写 setting', () => {
  const item = mcpServer.builtinMcpServerItem({
    baseUrl: 'http://127.0.0.1:8787',
    urlSource: 'request',
    publicUrlAvailable: true,
  });
  assert.equal(item.id, 0);
  assert.equal(item.builtin, true);
  assert.equal(item.locked, true);
  assert.equal(item.slug, 'subdeck');
  assert.equal(item.transport, 'http');
  assert.equal(item.directEnabled, true);
  assert.equal(item.enabled, true);
  assert.equal(item.directPath, '/mcp/s/subdeck');
  assert.equal(item.aliasPath, '/mcp');
  assert.equal(item.totalToolCount, 26);
  assert.equal(item.exposedToolCount, 22);
  assert.equal(item.readonlyToolCount, 12);
  assert.equal(item.availableToolCount, 21);
  assert.equal(item.status, 'enabled');
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM mcp_servers WHERE id = 0").get().c, 0);

  mcpServer.setMcpBuiltinEnabled(false);
  assert.equal(mcpServer.getMcpBuiltinEnabled(), false);
  assert.equal(mcpServer.builtinMcpServerItem().status, 'disabled');
  assert.equal(
    db.prepare("SELECT value FROM settings WHERE key = 'mcp_builtin_enabled'").get().value,
    '0'
  );
  mcpServer.setMcpBuiltinEnabled(true);
  assert.equal(mcpServer.getMcpBuiltinEnabled(), true);
});

/* ----------------------------- Token 单元 ----------------------------- */

function bearer(token) {
  return { headers: { authorization: `Bearer ${token}` } };
}

test('Token 只存哈希：明文仅创建/轮换返回，列表不含明文或哈希；端点绑定不可变', () => {
  const created = tokens.createMcpToken(
    { name: '内置只读', profile: 'readonly', expiresInDays: 90, toolScope: ['list_resources'] },
    { endpointType: 'resource', endpointId: 0 }
  );
  assert.match(created.token, /^sdk_[0-9a-f]{8}_[0-9a-f]{48}$/);
  assert.equal(created.item.tokenPrefix, created.token.slice(0, 12));
  assert.equal(created.item.endpointType, 'resource');
  assert.equal(created.item.endpointId, 0);
  assert.equal(created.item.status, 'active');
  assert.equal(created.item.permanent, false);
  assert.deepEqual(created.item.toolScope, ['list_resources']);

  const stored = db.prepare('SELECT * FROM mcp_tokens WHERE id = ?').get(created.item.id);
  assert.notEqual(stored.token_hash, created.token);
  assert.equal(stored.token_hash, tokens.hashToken(created.token));

  const serialized = JSON.stringify(tokens.listMcpTokens());
  assert.equal(serialized.includes(created.token), false);
  assert.equal(serialized.includes(stored.token_hash), false);
  assert.equal(serialized.includes('token_hash'), false);
  assert.equal(serialized.includes('tokenHash'), false);

  assert.equal(tokens.authenticateMcpRequest(bearer(created.token)).ok, true);
  assert.equal(tokens.authenticateMcpRequest({ headers: {} }).ok, false);
  assert.equal(
    tokens.authenticateMcpRequest({ headers: { authorization: `Token ${created.token}` } }).ok,
    false
  );
  assert.equal(
    tokens.authenticateMcpRequest({ headers: { authorization: `Bearer ${created.token}x` } }).ok,
    false
  );

  const other = tokens.createMcpToken(
    { name: '聚合', profile: 'full', permanent: true },
    { endpointType: 'aggregation', endpointId: 3 }
  );
  assert.equal(other.item.endpointType, 'aggregation');
  assert.equal(other.item.endpointId, 3);
  assert.equal(other.item.permanent, true);
  assert.equal(other.item.expiresAt, null);

  assert.equal(tokens.listMcpTokens({ endpointType: 'resource', endpointId: 0 }).length, 1);
  assert.equal(tokens.listMcpTokens({ endpointType: 'aggregation', endpointId: 3 }).length, 1);
});

test('Token 轮换/撤销/过期：旧明文立即失效，撤销端点 Token 可批量', () => {
  const created = tokens.createMcpToken(
    { name: '轮换', profile: 'full', permanent: true },
    { endpointType: 'resource', endpointId: 0 }
  );
  const rotated = tokens.rotateMcpToken(created.item.id);
  assert.notEqual(rotated.token, created.token);
  assert.equal(tokens.authenticateMcpRequest(bearer(created.token)).ok, false);
  assert.equal(tokens.authenticateMcpRequest(bearer(rotated.token)).ok, true);

  const revoked = tokens.revokeMcpToken(created.item.id);
  assert.equal(revoked.status, 'revoked');
  assert.equal(tokens.authenticateMcpRequest(bearer(rotated.token)).ok, false);
  assert.throws(() => tokens.rotateMcpToken(created.item.id), /已撤销/);

  const short = tokens.createMcpToken(
    { name: '过期', profile: 'readonly', expiresInDays: 1 },
    { endpointType: 'resource', endpointId: 0 }
  );
  db.prepare('UPDATE mcp_tokens SET expires_at = ? WHERE id = ?').run(
    new Date(Date.now() - 60_000).toISOString(),
    short.item.id
  );
  assert.equal(tokens.authenticateMcpRequest(bearer(short.token)).ok, false);
  assert.equal(tokens.listMcpTokens().find((item) => item.id === short.item.id).status, 'expired');

  const one = tokens.createMcpToken(
    { name: '批量 1' },
    { endpointType: 'resource', endpointId: 77 }
  );
  const two = tokens.createMcpToken(
    { name: '批量 2' },
    { endpointType: 'resource', endpointId: 77 }
  );
  const ids = tokens.revokeEndpointTokens('resource', 77);
  assert.deepEqual(ids.sort((a, b) => a - b), [one.item.id, two.item.id].sort((a, b) => a - b));
  assert.equal(tokens.authenticateMcpRequest(bearer(one.token)).ok, false);
  assert.equal(tokens.authenticateMcpRequest(bearer(two.token)).ok, false);
});

test('Token 参数校验：名称/限流/有效期/端点类型/Profile 非法均拒绝', () => {
  const endpoint = { endpointType: 'resource', endpointId: 0 };
  assert.throws(() => tokens.createMcpToken({ name: ' ' }, endpoint), /名称不能为空/);
  assert.throws(
    () => tokens.createMcpToken({ name: 'x', rateLimit: 0 }, endpoint),
    /每分钟限流/
  );
  assert.throws(
    () => tokens.createMcpToken({ name: 'x', rateLimit: 601 }, endpoint),
    /每分钟限流/
  );
  assert.throws(
    () => tokens.createMcpToken({ name: 'x', expiresInDays: 0 }, endpoint),
    /有效期/
  );
  assert.throws(
    () => tokens.createMcpToken({ name: 'x', profile: 'unknown' }, endpoint),
    /未知 Profile/
  );
  assert.throws(
    () =>
      tokens.createMcpToken(
        { name: 'x' },
        { endpointType: 'unknown', endpointId: 0 }
      ),
    /端点类型/
  );
  assert.equal(tokens.normalizeMcpRateLimit(1), 1);
  assert.equal(tokens.normalizeMcpRateLimit(600), 600);
  assert.deepEqual(tokens.normalizeToolScope(undefined), []);
  assert.deepEqual(tokens.normalizeToolScope(null), []);
  assert.deepEqual(tokens.normalizeToolScope(''), []);
  assert.deepEqual(tokens.normalizeToolScope([]), []);
  assert.deepEqual(tokens.normalizeToolScope([' a ', 'a', '']), ['a']);
  assert.throws(
    () => tokens.normalizeToolScope([' ', '']),
    (err) =>
      err.status === 400 &&
      err.extra?.code === 'invalid_tool_scope' &&
      err.extra?.field === 'toolScope',
    '空白数组不得静默退化为全部已启用'
  );
  assert.throws(
    () => tokens.normalizeToolScope(['a', 1]),
    (err) => err.status === 400 && err.extra?.code === 'invalid_tool_scope'
  );
});

/* ---------------------------- 公开地址解析 ---------------------------- */

const TRUSTED = {
  trustProxy: true,
  proxySecret: 'test-proxy-secret',
};

function reqWith(headers = {}, { encrypted = false, host = '127.0.0.1:8787' } = {}) {
  const lower = {};
  for (const [key, value] of Object.entries(headers)) lower[key.toLowerCase()] = value;
  if (!lower.host) lower.host = host;
  return {
    headers: lower,
    socket: { encrypted, remoteAddress: '127.0.0.1' },
    connection: { encrypted },
  };
}

test('公开地址优先级：配置 > 可信代理头 > 请求 Host/TLS > 相对路径', () => {
  const configured = publicUrl.resolvePublicUrl(
    reqWith({ 'x-forwarded-proto': 'https', 'x-forwarded-host': 'evil.example' }),
    {
      configured: 'https://subdeck.example.com/base/',
      ...TRUSTED,
      proxyToken: 'test-proxy-secret',
    }
  );
  assert.equal(configured.baseUrl, 'https://subdeck.example.com/base');
  assert.equal(configured.urlSource, 'configured');
  assert.equal(configured.publicUrlAvailable, true);
  assert.equal(configured.warning, null);
  assert.equal(configured.configuredInvalid, false);

  // 没有可信代理标记时伪造头无效，回退请求 Host。
  const forged = publicUrl.resolvePublicUrl(
    reqWith({ 'x-forwarded-proto': 'https', 'x-forwarded-host': 'evil.example' }),
    { configured: '', trustProxy: true, proxySecret: 'test-proxy-secret' }
  );
  assert.equal(forged.urlSource, 'request');
  assert.equal(forged.baseUrl, 'http://127.0.0.1:8787');

  // 伪造了 token 但 secret 不匹配：同样不可信。
  const wrongSecret = publicUrl.resolvePublicUrl(
    reqWith({
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'evil.example',
      'x-subdeck-proxy-token': 'guessed',
    }),
    { configured: '', trustProxy: true, proxySecret: 'test-proxy-secret' }
  );
  assert.equal(wrongSecret.baseUrl, 'http://127.0.0.1:8787');

  // 可信代理头生效，并支持路径前缀。
  const trusted = publicUrl.resolvePublicUrl(
    reqWith({
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'subdeck.example.com',
      'x-forwarded-prefix': '/deck',
      'x-subdeck-proxy-token': 'test-proxy-secret',
    }),
    { configured: '', ...TRUSTED, proxyToken: 'test-proxy-secret' }
  );
  assert.equal(trusted.urlSource, 'request');
  assert.equal(trusted.baseUrl, 'https://subdeck.example.com/deck');

  // TLS 直连。
  const tls = publicUrl.resolvePublicUrl(reqWith({}, { encrypted: true, host: 'deck.local:443' }), {});
  assert.equal(tls.baseUrl, 'https://deck.local:443');

  // 无 Host / 非法 Host → 相对路径。
  const relative = publicUrl.resolvePublicUrl({ headers: {}, socket: {} }, {});
  assert.equal(relative.baseUrl, '');
  assert.equal(relative.urlSource, 'relative');
  assert.equal(relative.publicUrlAvailable, false);
  assert.equal(relative.warning.code, 'public_url_unavailable');
});

test('公开地址校验：拒绝 query/hash/userinfo/控制字符，允许路径前缀与 IPv6', () => {
  assert.equal(publicUrl.normalizePublicBaseUrl(''), null);
  assert.equal(publicUrl.normalizePublicBaseUrl('https://example.com/'), 'https://example.com');
  assert.equal(
    publicUrl.normalizePublicBaseUrl('http://[::1]:8787/base/'),
    'http://[::1]:8787/base'
  );
  for (const value of [
    'ftp://example.com',
    'https://example.com/?token=x',
    'https://example.com/#x',
    'https://user:pass@example.com',
    'https://example.com/\u0007',
    'example.com',
  ]) {
    assert.equal(publicUrl.normalizePublicBaseUrl(value), null, value);
  }
  assert.equal(publicUrl.isValidHost('example.com'), true);
  assert.equal(publicUrl.isValidHost('127.0.0.1:8787'), true);
  assert.equal(publicUrl.isValidHost('[::1]:8787'), true);
  assert.equal(publicUrl.isValidHost('bad host'), false);
  assert.equal(publicUrl.isValidHost('evil.example/path'), false);
  assert.equal(publicUrl.buildPublicUrl('https://example.com/base', '/mcp'), 'https://example.com/base/mcp');
  assert.equal(publicUrl.buildPublicUrl('', '/mcp'), '/mcp');
});

/* ------------------------------ 网关纯函数 ------------------------------ */

test('路径解析：/mcp 等价 /mcp/s/subdeck，资源与聚合路径互不混淆', () => {
  assert.deepEqual(gateway.parseMcpPath('/mcp'), {
    type: 'resource',
    slug: 'subdeck',
    path: '/mcp',
    alias: true,
  });
  assert.deepEqual(gateway.parseMcpPath('/mcp/s/foo'), {
    type: 'resource',
    slug: 'foo',
    path: '/mcp/s/foo',
    alias: false,
  });
  assert.deepEqual(gateway.parseMcpPath('/mcp/g/bar'), {
    type: 'aggregation',
    slug: 'bar',
    path: '/mcp/g/bar',
    alias: false,
  });
  for (const value of ['/mcp/s/', '/mcp/g/a/b', '/mcp/x/foo', '/mcpfoo', '']) {
    assert.equal(gateway.parseMcpPath(value), null, value);
  }

  const builtin = gateway.resolveMcpEndpoint(gateway.parseMcpPath('/mcp'));
  assert.equal(builtin.endpoint.builtin, true);
  assert.equal(builtin.endpoint.id, 0);
  assert.equal(builtin.endpoint.type, 'resource');
  assert.equal(builtin.error, undefined);

  const missing = gateway.resolveMcpEndpoint(gateway.parseMcpPath('/mcp/s/not-exists'));
  assert.equal(missing.endpoint, null);
  assert.equal(missing.error, 'endpoint_not_found');
});

test('SSE：按端点广播 tools/list_changed，撤销 Token 关闭对应流', () => {
  const chunksA = [];
  const chunksB = [];
  const resA = {
    chunks: chunksA,
    write(value) {
      chunksA.push(String(value));
    },
    on() {},
    end() {
      this.ended = true;
    },
  };
  const resB = {
    chunks: chunksB,
    write(value) {
      chunksB.push(String(value));
    },
    on() {},
    end() {
      this.ended = true;
    },
  };
  gateway.registerMcpStream(101, resA, { endpointType: 'resource', endpointId: 0 });
  gateway.registerMcpStream(102, resB, { endpointType: 'aggregation', endpointId: 5 });

  assert.equal(gateway.broadcastToolsChanged('resource', 0), 1);
  assert.match(chunksA.join(''), /event: message/);
  assert.match(chunksA.join(''), /notifications\/tools\/list_changed/);
  assert.equal(chunksB.join(''), '');
  assert.equal(gateway.broadcastAllToolsChanged(), 2);

  assert.equal(gateway.closeMcpStreamsForToken(101), 1);
  assert.equal(resA.ended, true);
  assert.equal(gateway.broadcastToolsChanged('resource', 0), 0);
  assert.equal(gateway.closeMcpStreamsForEndpoint('aggregation', 5), 1);
  assert.equal(resB.ended, true);
});

test('限流常量与清理：IP 120 / 端点 300 / Token 默认 60（1–600）/ 工具 60 / 网络 30', () => {
  assert.equal(gateway.MCP_IP_RATE_PER_MINUTE, 120);
  assert.equal(gateway.MCP_ENDPOINT_RATE_PER_MINUTE, 300);
  assert.equal(gateway.MCP_TOOL_RATE_PER_MINUTE, 60);
  assert.equal(gateway.MCP_NETWORK_TOOL_RATE_PER_MINUTE, 30);
  assert.equal(tokens.MCP_TOKEN_RATE_DEFAULT, 60);
  assert.equal(tokens.MCP_TOKEN_RATE_MIN, 1);
  assert.equal(tokens.MCP_TOKEN_RATE_MAX, 600);
  assert.equal(gateway.MCP_BODY_LIMIT, 1024 * 1024);
  // hashToken 是稳定 SHA-256，不依赖随机盐。
  assert.equal(
    tokens.hashToken('abc'),
    crypto.createHash('sha256').update('abc').digest('hex')
  );
});
