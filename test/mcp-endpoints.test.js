import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-endpoints-'));
let child = null;
let base = '';
let cookie = '';
let serverLog = '';
let token = '';
let tokenId = 0;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function api(pathname, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

async function rpc(payload, { bearer = token, contentType = 'application/json' } = {}) {
  const headers = { 'content-type': contentType };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const response = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

async function waitForServer(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`临时服务提前退出：\n${serverLog}`);
    try {
      const response = await fetch(`${base}/api/auth/me`);
      if (response.ok) return;
    } catch {
      /* 尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

test.before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      ADMIN_PASSWORD: '',
      SUB_DECK_HOLIDAY_SCHEDULER: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => {
    serverLog += chunk;
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk;
  });
  await waitForServer();
  const setup = await api('/api/auth/setup', {
    method: 'POST',
    body: { username: 'mcptest', password: 'mcp-test-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ');

  const created = await api('/api/mcp/tokens', {
    method: 'POST',
    body: { name: '端点测试', profile: 'full', expiresInDays: 90 },
  });
  assert.equal(created.response.status, 201, created.text);
  token = created.json.token;
  tokenId = created.json.item.id;
  assert.match(token, /^sdk_[0-9a-f]{8}_[0-9a-f]{48}$/);
  assert.equal(created.response.headers.get('cache-control'), 'no-store');
});

test.after(async () => {
  if (child) {
    const current = child;
    child = null;
    current.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000);
      current.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (current.exitCode === null) current.kill('SIGKILL');
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('GET /api/mcp/servers：内置项置顶且字段完整；外部列表仍可用', async () => {
  const result = await api('/api/mcp/servers');
  assert.equal(result.response.status, 200, result.text);
  const { items } = result.json;
  assert.equal(items[0].id, 0);
  assert.equal(items[0].builtin, true);
  assert.equal(items[0].name, 'subdeck');
  assert.equal(items[0].transport, 'http');
  assert.equal(items[0].urlConfigured, false);
  assert.equal(result.json.builtinCount, 1);
  assert.equal(result.json.serverCount, result.json.items.length);
});

test('内置项只允许 {enabled}；停用后 /mcp 返回 403 server_disabled，启用后恢复', async () => {
  const invalid = await api('/api/mcp/servers/0', {
    method: 'PUT',
    body: { name: 'changed' },
  });
  assert.equal(invalid.response.status, 400, invalid.text);
  const invalidUrl = await api('/api/mcp/servers/0', {
    method: 'PUT',
    body: { url: 'https://evil.example.com/mcp' },
  });
  assert.equal(invalidUrl.response.status, 400, invalidUrl.text);
  const invalidTransport = await api('/api/mcp/servers/0', {
    method: 'PUT',
    body: { transport: 'stdio' },
  });
  assert.equal(invalidTransport.response.status, 400, invalidTransport.text);
  const deleted = await api('/api/mcp/servers/0', { method: 'DELETE' });
  assert.equal(deleted.response.status, 400, deleted.text);

  const disabled = await api('/api/mcp/servers/0', { method: 'PUT', body: { enabled: false } });
  assert.equal(disabled.response.status, 200, disabled.text);
  assert.equal(disabled.json.server.enabled, false);

  const blocked = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  assert.equal(blocked.response.status, 403, blocked.text);
  assert.equal(blocked.json.error.data.error_code, 'server_disabled');

  const enabled = await api('/api/mcp/servers/0', { method: 'PUT', body: { enabled: true } });
  assert.equal(enabled.response.status, 200, enabled.text);
});

test('POST /mcp：401 Bearer 认证、initialize/ping/通知、tools/list 与 tools/call', async () => {
  const unauthorized = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize' }, { bearer: '' });
  assert.equal(unauthorized.response.status, 401, unauthorized.text);
  assert.match(unauthorized.response.headers.get('www-authenticate') || '', /Bearer/);
  assert.equal(unauthorized.json.error.data.error_code, 'unauthorized');

  // 只接受 Authorization: Bearer；query / Cookie 即使带有效 Token 也不能通过。
  const queryToken = await fetch(`${base}/mcp?token=${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  assert.equal(queryToken.status, 401);
  const cookieToken = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `subdeck_mcp_token=${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  assert.equal(cookieToken.status, 401);

  const wrongMethod = await fetch(`${base}/mcp`, { method: 'PUT' });
  assert.equal(wrongMethod.status, 405);

  const initialized = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  assert.equal(initialized.response.status, 200, initialized.text);
  assert.equal(initialized.response.headers.get('cache-control'), 'no-store');
  assert.equal(initialized.json.result.serverInfo.name, 'subdeck');
  assert.equal(initialized.json.result.capabilities.tools.listChanged, true);

  const notification = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(notification.response.status, 202);
  assert.equal(notification.text, '');

  const listed = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(listed.response.status, 200, listed.text);
  assert.ok(listed.json.result.tools.length > 0);
  assert.equal(
    listed.json.result.tools.some((tool) => tool.name.startsWith('propose_')),
    false
  );

  const called = await rpc({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'list_resources', arguments: {} },
  });
  assert.equal(called.response.status, 200, called.text);
  assert.equal(called.json.result.isError, false);
  assert.equal(called.json.result.content[0].type, 'text');

  const unknown = await rpc({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'propose_create_resource', arguments: {} },
  });
  assert.equal(unknown.json.error.code, -32602);
  assert.equal(unknown.json.error.data.error_code, 'tool_not_found');

  const parseError = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: '{',
  });
  assert.equal(parseError.status, 200);
  assert.equal((await parseError.json()).error.code, -32700);

  const unsupportedType = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain', authorization: `Bearer ${token}` },
    body: '{}',
  });
  assert.equal(unsupportedType.status, 415);

  const tooLarge = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping', pad: 'x'.repeat(1024 * 1024 + 1) }),
  });
  assert.equal(tooLarge.status, 413);
});

test('GET /mcp：SSE 头、endpoint 事件与 no-store，断开后可重连', async () => {
  const controller = new AbortController();
  const response = await fetch(`${base}/mcp`, {
    headers: { authorization: `Bearer ${token}` },
    signal: controller.signal,
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /text\/event-stream/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-accel-buffering'), 'no');
  const reader = response.body.getReader();
  const first = await reader.read();
  assert.match(Buffer.from(first.value || []).toString('utf8'), /event: endpoint/);
  controller.abort();
  await reader.cancel().catch(() => {});
});

test('工具开关 API：保存完整草稿，禁用后 tools/call 返回 tool_disabled', async () => {
  const config = await api('/api/mcp/tools');
  assert.equal(config.response.status, 200, config.text);
  assert.equal(config.json.tools.length, 26);
  assert.deepEqual(
    config.json.categories.map((item) => item.id),
    ['resource', 'content', 'check', 'subscription', 'ai', 'system', 'admin']
  );

  const saved = await api('/api/mcp/tools', {
    method: 'PUT',
    body: {
      categories: Object.fromEntries(config.json.categories.map((item) => [item.id, true])),
      tools: Object.fromEntries(
        config.json.tools.map((tool) => [tool.name, tool.name !== 'list_resources'])
      ),
    },
  });
  assert.equal(saved.response.status, 200, saved.text);
  assert.equal(saved.json.affectedTokens >= 1, true);
  assert.equal(typeof saved.json.listChangedSent, 'boolean');

  const blocked = await rpc({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'list_resources', arguments: {} },
  });
  assert.equal(blocked.json.error.data.error_code, 'tool_disabled');

  const restored = await api('/api/mcp/tools/reset', { method: 'POST' });
  assert.equal(restored.response.status, 200, restored.text);
  const after = await rpc({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'list_resources', arguments: {} },
  });
  assert.equal(after.json.result.isError, false);
});

test('Token 列表/预览/可见工具/撤销：不返回明文或哈希', async () => {
  const listed = await api('/api/mcp/tokens');
  assert.equal(listed.response.status, 200, listed.text);
  assert.equal(listed.json.items.length >= 1, true);
  assert.ok(listed.json.summary);
  assert.equal(listed.text.includes(token), false);
  assert.equal(listed.text.includes('token_hash'), false);

  const preview = await api('/api/mcp/tokens/preview?profile=readonly');
  assert.equal(preview.response.status, 200, preview.text);
  assert.equal(preview.json.scope, 'read');
  assert.equal(preview.json.count, preview.json.tools.length);

  const visible = await api(`/api/mcp/tokens/${tokenId}/tools`);
  assert.equal(visible.response.status, 200, visible.text);
  assert.equal(visible.json.token.prefix, token.slice(0, 12));
  assert.equal(visible.text.includes(token), false);

  const revoked = await api(`/api/mcp/tokens/${tokenId}/revoke`, {
    method: 'POST',
    body: { confirm: true },
  });
  assert.equal(revoked.response.status, 200, revoked.text);
  assert.equal(revoked.json.item.status, 'revoked');

  const blocked = await rpc({ jsonrpc: '2.0', id: 7, method: 'initialize' });
  assert.equal(blocked.response.status, 401, blocked.text);
});

test('导出：未配置公网地址时省略内置并 warning，外部导出仍可用；no-store', async () => {
  const result = await api('/api/mcp/export?format=claude&builtinOnly=1');
  assert.equal(result.response.status, 200, result.text);
  assert.equal(result.response.headers.get('cache-control'), 'no-store');
  assert.equal(result.json.builtinIncluded, false);
  assert.equal(result.json.builtinOnly, true);
  assert.equal(result.json.serverCount, 0);
  assert.deepEqual(
    result.json.warnings.map((item) => item.code),
    ['public_base_url_missing']
  );
  assert.equal(result.text.includes('sdk_'), false);
});

test('AI 请求拒绝未知 task', async () => {
  const result = await api('/api/ai/chat', {
    method: 'POST',
    body: { messages: [{ role: 'user', content: 'hi' }], task: 'unknown' },
  });
  assert.equal(result.response.status, 400, result.text);
  assert.match(result.text, /不支持的任务类型/);
});
