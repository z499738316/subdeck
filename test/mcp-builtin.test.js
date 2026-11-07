import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-builtin-'));
process.env.DATA_DIR = dataDir;

const mcp = await import('../src/mcp-server.js');
const { db } = await import('../src/db.js');
const { createAiToolContext, executeAiTool } = await import('../src/ai-tools.js');

test.before(() => {
  mcp.ensureMcpProfiles();
});

test.beforeEach(() => {
  mcp.resetMcpToolPrefs();
  mcp.resetMcpRateLimits();
});

test.after(() => {
  mcp.closeAllMcpStreams();
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function ctxFor(token) {
  return {
    token: {
      id: token.id,
      name: token.name,
      profile: token.profile,
      rate_limit: token.rateLimit,
    },
    ip: '127.0.0.1',
    userAgent: 'node-test',
  };
}

test('Profile 与工具配置：26 工具、7 分类、22 个 MCP 可暴露只读工具', () => {
  const profiles = mcp.listMcpProfiles();
  assert.deepEqual(profiles.map((item) => item.key), ['readonly', 'builder', 'full', 'admin']);

  const config = mcp.getMcpToolConfigForClient();
  assert.equal(config.tools.length, 26);
  assert.deepEqual(
    config.categories.map((item) => item.id),
    ['resource', 'content', 'check', 'subscription', 'ai', 'system', 'admin']
  );
  assert.equal(config.readonlyToolCount, 22);
  assert.equal(config.categories.find((item) => item.id === 'admin').triState, 'off');

  const readonly = mcp.getEffectiveTools({ profile: 'readonly' });
  assert.ok(readonly.length > 0);
  assert.ok(readonly.every((tool) => tool.risk === 'read'));
  const full = mcp.getEffectiveTools({ profile: 'full' });
  assert.ok(full.length >= readonly.length);
  assert.ok(full.every((tool) => tool.mcpExposed && tool.risk !== 'write'));
  assert.equal(full.some((tool) => tool.name.startsWith('propose_')), false);
  // 未配置搜索 Provider 时 web_search 依赖不可用：不进 tools/list，配置行给出原因。
  assert.equal(full.some((tool) => tool.name === 'web_search'), false);
  const searchRow = config.tools.find((tool) => tool.name === 'web_search');
  assert.equal(searchRow.available, false);
  assert.match(searchRow.unavailableReason, /未配置搜索 Provider/);
});

test('两级开关：分类关闭覆盖工具开，重新打开恢复工具状态', () => {
  const changed = mcp.updateMcpToolPrefs({
    categories: { resource: false },
    tools: { list_resources: true },
  });
  assert.equal(changed.changed, 2);
  assert.equal(changed.categories.includes('resource'), true);

  let config = mcp.getMcpToolConfigForClient();
  const listTool = config.tools.find((tool) => tool.name === 'list_resources');
  assert.equal(listTool.enabled, false);
  assert.equal(config.categories.find((item) => item.id === 'resource').triState, 'off');
  assert.equal(mcp.getEffectiveTools({ profile: 'full' }).some((tool) => tool.name === 'list_resources'), false);

  mcp.updateMcpToolPrefs({ categories: { resource: true } });
  config = mcp.getMcpToolConfigForClient();
  assert.equal(config.tools.find((tool) => tool.name === 'list_resources').enabled, true);
  assert.equal(config.categories.find((item) => item.id === 'resource').triState, 'on');

  const reset = mcp.resetMcpToolPrefs();
  assert.equal(reset.effectiveCount, mcp.getEffectiveTools({ profile: 'full' }).length);
});

test('Token 只存哈希：明文仅创建/轮换返回，列表不含明文或哈希', () => {
  const created = mcp.createMcpToken({ name: '笔记本', profile: 'readonly', expiresInDays: 90 });
  assert.match(created.token, /^sdk_[0-9a-f]{8}_[0-9a-f]{48}$/);
  assert.equal(created.item.prefix, created.token.slice(0, 12));
  assert.equal(created.item.status, 'active');
  assert.equal(created.item.permanent, false);
  assert.ok(created.item.visibleToolCount > 0);

  const stored = db.prepare('SELECT * FROM mcp_tokens WHERE id = ?').get(created.item.id);
  assert.notEqual(stored.token_hash, created.token);
  assert.equal(
    stored.token_hash,
    crypto.createHash('sha256').update(created.token).digest('hex')
  );

  const listed = mcp.listMcpTokens();
  const serialized = JSON.stringify(listed);
  assert.equal(serialized.includes(created.token), false);
  assert.equal(serialized.includes('token_hash'), false);
  assert.equal(serialized.includes('tokenHash'), false);

  const auth = mcp.authenticateMcpRequest({
    headers: { authorization: `Bearer ${created.token}` },
  });
  assert.equal(auth.ok, true);
  assert.equal(mcp.authenticateMcpRequest({ headers: {} }).ok, false);
  assert.equal(
    mcp.authenticateMcpRequest({ headers: { authorization: `Token ${created.token}` } }).ok,
    false
  );
});

test('Token 轮换与撤销：旧明文立即失效，过期 Token 拒绝认证', () => {
  const created = mcp.createMcpToken({ name: '手机', profile: 'full', permanent: true });
  assert.equal(created.item.permanent, true);
  assert.equal(created.item.expiresAt, null);

  const rotated = mcp.rotateMcpToken(created.item.id);
  assert.notEqual(rotated.token, created.token);
  assert.equal(
    mcp.authenticateMcpRequest({ headers: { authorization: `Bearer ${created.token}` } }).ok,
    false
  );
  assert.equal(
    mcp.authenticateMcpRequest({ headers: { authorization: `Bearer ${rotated.token}` } }).ok,
    true
  );

  const revoked = mcp.revokeMcpToken(created.item.id);
  assert.equal(revoked.status, 'revoked');
  assert.equal(
    mcp.authenticateMcpRequest({ headers: { authorization: `Bearer ${rotated.token}` } }).ok,
    false
  );

  const short = mcp.createMcpToken({ name: '过期', profile: 'readonly', expiresInDays: 1 });
  db.prepare('UPDATE mcp_tokens SET expires_at = ? WHERE id = ?').run(
    new Date(Date.now() - 60_000).toISOString(),
    short.item.id
  );
  assert.equal(
    mcp.authenticateMcpRequest({ headers: { authorization: `Bearer ${short.token}` } }).ok,
    false
  );
  assert.equal(mcp.listMcpTokens().find((item) => item.id === short.item.id).status, 'expired');
});

test('JSON-RPC：initialize、ping、通知、tools/list、无效 cursor 与未知方法', async () => {
  const token = mcp.createMcpToken({ name: 'rpc', profile: 'readonly' }).item;
  const ctx = ctxFor(token);

  const initialized = await mcp.processMcpMessage(
    { jsonrpc: '2.0', id: 1, method: 'initialize' },
    ctx
  );
  assert.equal(initialized.result.protocolVersion, mcp.MCP_PROTOCOL_VERSION);
  assert.equal(initialized.result.capabilities.tools.listChanged, true);
  assert.equal(initialized.result.serverInfo.name, 'subdeck');
  assert.equal(initialized.result.serverInfo.version, mcp.MCP_SERVER_VERSION);

  const ping = await mcp.processMcpMessage({ jsonrpc: '2.0', id: 2, method: 'ping' }, ctx);
  assert.deepEqual(ping.result, {});

  const notification = await mcp.processMcpMessage(
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    ctx
  );
  assert.equal(notification, null);

  const list = await mcp.processMcpMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, ctx);
  assert.ok(list.result.tools.length > 0);
  assert.equal(list.result.nextCursor, undefined);
  assert.ok(list.result.tools.every((tool) => tool.inputSchema.additionalProperties === false));

  const cursor = Buffer.from('0').toString('base64url');
  const withCursor = await mcp.processMcpMessage(
    { jsonrpc: '2.0', id: 4, method: 'tools/list', params: { cursor } },
    ctx
  );
  assert.ok(withCursor.result.tools.length > 0);

  const badCursor = await mcp.processMcpMessage(
    {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/list',
      params: { cursor: Buffer.from('not-a-number').toString('base64url') },
    },
    ctx
  );
  assert.equal(badCursor.error.code, -32602);
  assert.equal(badCursor.error.data.error_code, 'invalid_cursor');

  const unknown = await mcp.processMcpMessage(
    { jsonrpc: '2.0', id: 6, method: 'resources/list' },
    ctx
  );
  assert.equal(unknown.error.code, -32601);
});

test('tools/call：名未知/写工具被拒绝、禁用返回 tool_disabled、参数校验与成功结果', async () => {
  const token = mcp.createMcpToken({ name: 'call', profile: 'full' }).item;
  const ctx = ctxFor(token);

  const writeTool = await mcp.processMcpMessage(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose_create_resource', arguments: {} } },
    ctx
  );
  assert.equal(writeTool.error.data.error_code, 'tool_not_found');

  const unknown = await mcp.processMcpMessage(
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'nope', arguments: {} } },
    ctx
  );
  assert.equal(unknown.error.data.error_code, 'tool_not_found');

  mcp.updateMcpToolPrefs({ prefs: { list_resources: false } });
  const disabled = await mcp.processMcpMessage(
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_resources', arguments: {} } },
    ctx
  );
  assert.equal(disabled.error.data.error_code, 'tool_disabled');
  mcp.resetMcpToolPrefs();

  const invalid = await mcp.processMcpMessage(
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'validate_resource', arguments: { kind: 'nope' } },
    },
    ctx
  );
  assert.equal(invalid.error.code, -32602);
  assert.equal(invalid.error.data.error_code, 'invalid_arguments');

  const ok = await mcp.processMcpMessage(
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'list_resources', arguments: {} } },
    ctx
  );
  assert.equal(ok.result.isError, false);
  assert.equal(ok.result.content[0].type, 'text');
  assert.equal(typeof ok.result.structuredContent, 'object');
  assert.equal(JSON.parse(ok.result.content[0].text).ok, true);
});

test('Token 级限流：超过每分钟额度返回 rate_limited 与 Retry-After', async () => {
  const created = mcp.createMcpToken({ name: '限流', profile: 'full', rateLimit: 1 });
  const ctx = ctxFor(created.item);
  mcp.resetMcpRateLimits();

  const first = await mcp.processMcpMessage(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_resources', arguments: {} } },
    ctx
  );
  assert.equal(first.result.isError, false);

  const second = await mcp.processMcpMessage(
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_resources', arguments: {} } },
    ctx
  );
  assert.equal(second.error.code, -32000);
  assert.equal(second.error.data.error_code, 'rate_limited');
  assert.equal(second._httpStatus, 429);
  assert.ok(second._retryAfter >= 1);
});

test('IP 限流 120/分钟与网络工具 30/分钟按作用域分别生效', () => {
  mcp.resetMcpRateLimits();
  const token = { id: 9901, rate_limit: 600 };
  const readTool = { name: 'list_resources', risk: 'read' };
  for (let index = 0; index < 120; index += 1) {
    assert.equal(
      mcp.consumeMcpRateLimit({ token, ip: '10.0.0.1', tool: readTool }).ok,
      true,
      `第 ${index + 1} 次 IP 限流不应拦截`
    );
  }
  const ipBlocked = mcp.consumeMcpRateLimit({ token, ip: '10.0.0.1', tool: readTool });
  assert.equal(ipBlocked.ok, false);
  assert.equal(ipBlocked.scope, 'ip');
  assert.ok(ipBlocked.retryAfter >= 1);

  mcp.resetMcpRateLimits();
  const networkTool = { name: 'fetch_raw', risk: 'network' };
  for (let index = 0; index < 30; index += 1) {
    assert.equal(
      mcp.consumeMcpRateLimit({ token, ip: '10.0.0.2', tool: networkTool }).ok,
      true,
      `第 ${index + 1} 次网络工具限流不应拦截`
    );
  }
  const toolBlocked = mcp.consumeMcpRateLimit({ token, ip: '10.0.0.2', tool: networkTool });
  assert.equal(toolBlocked.ok, false);
  assert.equal(toolBlocked.scope, 'tool');
  assert.ok(toolBlocked.retryAfter >= 1);
  // 网络工具桶按工具全局计数；只读工具与其他工具不受影响。
  const otherIp = mcp.consumeMcpRateLimit({ token, ip: '10.0.0.3', tool: networkTool });
  assert.equal(otherIp.ok, false);
  assert.equal(otherIp.scope, 'tool');
  assert.equal(
    mcp.consumeMcpRateLimit({ token, ip: '10.0.0.2', tool: readTool }).ok,
    true
  );
});

test('内置启停与公网地址：默认开启；缺失 public_base_url 时 url 为空且标记未配置', () => {
  const item = mcp.builtinMcpServerItem();
  assert.equal(item.id, 0);
  assert.equal(item.builtin, true);
  assert.equal(item.name, 'subdeck');
  assert.equal(item.transport, 'http');
  assert.equal(item.enabled, true);
  assert.equal(item.urlConfigured, false);
  assert.equal(item.url, '');
  assert.equal(item.readonlyToolCount, 22);
  assert.ok(item.tokenCount >= 0);

  mcp.setMcpBuiltinEnabled(false);
  assert.equal(mcp.getMcpBuiltinEnabled(), false);
  assert.equal(mcp.builtinMcpServerItem().status, 'disabled');
  mcp.setMcpBuiltinEnabled(true);
  assert.equal(mcp.getMcpBuiltinEnabled(), true);
});

test('审计记录：URL/query 中的密钥被脱敏，不写入明文', async () => {
  const token = mcp.createMcpToken({ name: 'audit', profile: 'full' }).item;
  const ctx = ctxFor(token);
  const result = await mcp.processMcpMessage(
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'fetch_raw',
        arguments: { url: 'http://127.0.0.1/private?token=audit-secret-value&key=other-secret' },
      },
    },
    ctx
  );
  assert.equal(result.result.isError, true);
  const row = db
    .prepare("SELECT detail FROM audit_logs WHERE action = 'mcp.call' ORDER BY id DESC LIMIT 1")
    .get();
  assert.ok(row);
  assert.equal(String(row.detail).includes('audit-secret-value'), false);
  assert.equal(String(row.detail).includes('other-secret'), false);
  assert.match(String(row.detail), /REDACTED/);
});

test('同一工具经网页助手与经 MCP 调用，结果 JSON 结构一致', async () => {
  const token = mcp.createMcpToken({ name: '等价', profile: 'full' }).item;
  const ctx = ctxFor(token);
  const args = {
    kind: 'rules',
    rule_type: 'proxy',
    content: 'DOMAIN,example.com,PROXY',
  };
  const direct = await executeAiTool('validate_resource', args, createAiToolContext());
  const viaMcp = await mcp.processMcpMessage(
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'validate_resource', arguments: args },
    },
    ctx
  );
  assert.equal(viaMcp.result.isError, false);
  assert.deepEqual(viaMcp.result.structuredContent, direct);
  assert.deepEqual(JSON.parse(viaMcp.result.content[0].text), direct);
});

test('SSE 广播：注册流后发送 tools/list_changed，并可统计接收端数量', () => {
  const chunks = [];
  const res = {
    write(value) {
      chunks.push(String(value));
    },
    on() {},
    end() {},
  };
  mcp.registerMcpStream(99, res);
  const sent = mcp.broadcastMcpToolsChanged();
  assert.equal(sent, 1);
  const text = chunks.join('');
  assert.match(text, /event: message/);
  assert.match(text, /notifications\/tools\/list_changed/);
  mcp.unregisterMcpStream(99, res);
  assert.equal(mcp.broadcastMcpToolsChanged(), 0);
});
