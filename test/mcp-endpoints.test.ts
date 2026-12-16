import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { generateSecretKey } from '../src/platform/crypto.js';

/*
 * 1.32.0 MCP 网关集成测试：
 * - 资源直连 / 聚合两层 / 端点绑定 / 隔离 / 错误码 / 分页 / SSE；
 * - http / sse / ws / stdio 四种上游真实 mock；
 * - stdio 超时、巨量输出、忽略 SIGTERM、env 白名单、cwd 约束；
 * - 公开地址与 Host 伪造；Token 限流与审计脱敏。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-endpoints-'));
// 3.0 空库不生成 secret.key；MCP 端点配置加密需要配对 key（见 schema-3.0 §9）。
generateSecretKey(path.join(dataDir, 'secret.key'));
const stdioFixture = path.join(dataDir, 'mcp-mock-stdio.ts');
fs.copyFileSync(path.join(root, 'test/fixtures/mcp-mock-stdio.ts'), stdioFixture);
const httpFixture = path.join(root, 'test/fixtures/mcp-mock-http.ts');
const wsFixture = path.join(root, 'test/fixtures/mcp-mock-ws.ts');

let child: ChildProcess | null = null;
let base = '';
let cookie = '';
let serverLog = '';
const mocks: ChildProcess[] = [];
let httpPort = 0;
let ssePort = 0;
let wsPort = 0;

type ApiOptions = {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
};
type RpcOptions = {
  token?: string;
  pathName?: string;
  headers?: Record<string, string>;
};
type Tool = {
  name: string;
  inputSchema?: { additionalProperties?: boolean };
};
type McpServer = {
  id: number;
  slug: string;
  transport?: string;
  directEnabled?: boolean;
  directPath?: string;
  hasConfig?: boolean;
  envCount?: number;
};
type TokenInfo = {
  plaintext: string;
  item: { id: number; name: string };
};
type Aggregation = {
  id: number;
  slug: string;
  name?: string;
};
type ToolConfig = {
  toolCount: number;
  notice?: string;
  tools: Tool[];
};
type FieldError = {
  path: string;
  message?: string;
};
type AuditLogEntry = {
  detail?: { endpointSlug?: string; tool?: string };
};

function freePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function waitForPort(port: number, timeoutMs = 10_000): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const attempt = () => {
      const socket = net.connect({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() > deadline) reject(new Error(`端口 ${port} 未就绪`));
        else setTimeout(attempt, 60);
      });
    };
    attempt();
  });
}

async function api(pathname: string, { method = 'GET', body, headers = {} }: ApiOptions = {}) {
  const finalHeaders: Record<string, string> = { ...headers };
  if (body !== undefined) finalHeaders['content-type'] = 'application/json';
  if (cookie) finalHeaders.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

async function rpc(payload: unknown, { token, pathName = '/mcp', headers = {} }: RpcOptions = {}) {
  const response = await fetch(`${base}${pathName}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

function toolCall(name: string, args: Record<string, unknown> = {}, id = 1) {
  return { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } };
}

async function createResource(body: unknown): Promise<McpServer> {
  const result = await api('/api/v1/mcp/servers', { method: 'POST', body });
  assert.equal(result.response.status, 201, result.text);
  return result.json.data.server;
}

async function createToken(
  endpointType: string,
  id: number,
  body: Record<string, unknown> = {},
): Promise<TokenInfo> {
  const pathName =
    endpointType === 'aggregation'
      ? `/api/v1/mcp/aggregations/${id}/tokens`
      : `/api/v1/mcp/servers/${id}/tokens`;
  const result = await api(pathName, {
    method: 'POST',
    body: { name: `token-${id}-${Date.now()}`, profile: 'full', rateLimit: 600, ...body },
  });
  assert.equal(result.response.status, 201, result.text);
  assert.match(result.json.data.plaintext, /^sk-[A-Za-z0-9]{48}$/);
  return result.json.data;
}

async function enableResourceTools(id: number): Promise<ToolConfig> {
  const config = await api(`/api/v1/mcp/servers/${id}/tools`);
  assert.equal(config.response.status, 200, config.text);
  const tools = Object.fromEntries(config.json.data.tools.map((tool: Tool) => [tool.name, true]));
  const saved = await api(`/api/v1/mcp/servers/${id}/tools`, { method: 'PUT', body: { tools } });
  assert.equal(saved.response.status, 200, saved.text);
  return config.json.data;
}

async function setDirect(id: number, directEnabled: boolean): Promise<McpServer> {
  const result = await api(`/api/v1/mcp/servers/${id}`, {
    method: 'PUT',
    body: { directEnabled },
  });
  assert.equal(result.response.status, 200, result.text);
  return result.json.data.server;
}

async function createHttpResource(
  name: string,
  port: number,
  extra: Record<string, unknown> = {},
): Promise<McpServer> {
  return createResource({
    name,
    transport: 'http',
    url: `http://127.0.0.1:${port}/mcp`,
    allowPrivate: true,
    directEnabled: false,
    timeout: 3,
    ...extra,
  });
}

function cookieHeader(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
}

test.before(async () => {
  httpPort = await freePort();
  ssePort = await freePort();
  wsPort = await freePort();
  const mockSpecs: [string, string[]][] = [
    [httpFixture, [String(httpPort), 'http', '2']],
    [httpFixture, [String(ssePort), 'sse', '2']],
    [wsFixture, [String(wsPort)]],
  ];
  for (const [script, args] of mockSpecs) {
    const proc = spawn(process.execPath, [script, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proc.stdout.on('data', () => {});
    proc.stderr.on('data', () => {});
    mocks.push(proc);
  }
  await Promise.all([waitForPort(httpPort), waitForPort(ssePort), waitForPort(wsPort)]);

  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--no-warnings', 'dist/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      ADMIN_PASSWORD: '',
      SUB_DECK_HOLIDAY_SCHEDULER: '0',
      MOCK_PARENT_SECRET: 'should-not-leak-to-stdio',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (chunk) => {
    serverLog += chunk;
  });
  child.stderr?.on('data', (chunk) => {
    serverLog += chunk;
  });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`临时服务提前退出：\n${serverLog}`);
    try {
      const response = await fetch(`${base}/api/auth/me`);
      if (response.ok) break;
    } catch {
      /* 等待启动 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const setup = await api('/api/v1/auth/setup', {
    method: 'POST',
    body: { username: 'mcpgateway', password: 'mcp-gateway-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = cookieHeader(setup.response.headers);
});

test.after(async () => {
  if (child) {
    const current = child;
    child = null;
    current.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      current.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (current.exitCode === null) current.kill('SIGKILL');
  }
  for (const proc of mocks) {
    try {
      proc.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  }
  // 清理可能残留的 stdio mock 进程（忽略 SIGTERM 的用例）。
  try {
    const listing = execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' });
    for (const line of listing.split('\n')) {
      if (!line.includes(stdioFixture)) continue;
      const pid = Number(line.trim().split(/\s+/)[0]);
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* ignore */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/* ------------------------- 内置服务 / 公开地址 ------------------------- */

test('内置资源置顶、只允许启停；公开地址按配置/请求推导，伪造 Host 不采信', async () => {
  await assertBuiltinResourceList();
  await assertBuiltinWriteProtected();
  await assertPublicUrlFromRequest();
  await assertConfiguredPublicBaseUrl();
  await assertRelativeExportWithoutPublicBaseUrl();
});

async function assertBuiltinResourceList() {
  const list = await api('/api/v1/mcp/servers');
  assert.equal(list.response.status, 200, list.text);
  const builtin = list.json.meta.builtin;
  assert.equal(builtin.id, 0);
  assert.equal(builtin.builtin, true);
  assert.equal(builtin.locked, true);
  assert.equal(builtin.slug, 'subdeck');
  assert.equal(builtin.transport, 'http');
  assert.equal(builtin.directPath, '/mcp/s/subdeck');
  assert.equal(builtin.aliasPath, '/mcp');
  assert.equal(builtin.totalToolCount, 25);
  assert.equal(builtin.exposedToolCount, 21);
  assert.equal(builtin.readonlyToolCount, 12);
  assert.equal(builtin.availableToolCount, 21);
  assert.equal(list.json.meta.builtinCount, 1);
  assert.deepEqual(list.json.data, [], 'data 只含外部项');
}

async function assertBuiltinWriteProtected() {
  for (const [body, label] of [
    [{ name: 'x' }, 'name'],
    [{ url: 'https://evil.example/mcp' }, 'url'],
    [{ transport: 'stdio' }, 'transport'],
    [{ enabled: false, name: 'x' }, 'extra'],
  ]) {
    const result = await api('/api/v1/mcp/servers/0', { method: 'PUT', body });
    assert.equal(result.response.status, 400, `${label}: ${result.text}`);
  }
  const deleted = await api('/api/v1/mcp/servers/0', { method: 'DELETE' });
  assert.equal(deleted.response.status, 400, deleted.text);
  assert.equal(deleted.json.error.code, 'builtin_locked');
}

async function assertPublicUrlFromRequest() {
  // 未配置公开地址：按请求 Host 推导；伪造 X-Forwarded-Host 不采信。
  const forged = await api('/api/v1/mcp/servers', {
    headers: { 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' },
  });
  assert.equal(forged.response.status, 200, forged.text);
  assert.ok(forged.json.meta.builtin.url.startsWith(base), forged.json.meta.builtin.url);
  assert.equal(forged.text.includes('evil.example'), false);
  assert.equal(forged.json.meta.publicUrlAvailable, true);

  const publicInfo = await api('/api/v1/mcp/public-url');
  assert.equal(publicInfo.response.status, 200);
  assert.equal(publicInfo.json.data.urlSource, 'request');
  assert.equal(publicInfo.json.data.baseUrl, base);
}

async function assertConfiguredPublicBaseUrl() {
  const invalid = await api('/api/v1/settings', {
    method: 'PUT',
    body: { publicBaseUrl: 'https://public.example.com/base?token=secret' },
  });
  assert.equal(invalid.response.status, 422, invalid.text);
  assert.equal(invalid.json.error.code, 'validation_failed');
  assert.ok(
    invalid.json.error.fieldErrors.some((item: FieldError) => item.path.endsWith('publicBaseUrl')),
  );

  const saved = await api('/api/v1/settings', {
    method: 'PUT',
    body: { publicBaseUrl: 'https://public.example.com/base/' },
  });
  assert.equal(saved.response.status, 200, saved.text);
  const configured = await api('/api/v1/mcp/servers');
  assert.equal(configured.json.meta.builtin.url, 'https://public.example.com/base/mcp/s/subdeck');
  assert.equal(configured.json.meta.builtin.aliasUrl, 'https://public.example.com/base/mcp');
  assert.equal(configured.json.meta.urlSource, 'configured');

  const exportBuiltin = await api('/api/v1/mcp/export?target=resource&id=0');
  assert.equal(exportBuiltin.response.status, 200, exportBuiltin.text);
  assert.equal(exportBuiltin.response.headers.get('cache-control'), 'no-store');
  assert.ok(
    JSON.stringify(exportBuiltin.json.data.config).includes(
      'https://public.example.com/base/mcp/s/subdeck',
    ),
  );
  assert.equal(exportBuiltin.text.includes('sk-'), false);
}

async function assertRelativeExportWithoutPublicBaseUrl() {
  // 清空配置后导出使用相对路径 + public_url_unavailable，不再出现旧 warning。
  await api('/api/v1/settings', { method: 'PUT', body: { publicBaseUrl: '' } });
  const relative = await api('/api/v1/mcp/export?target=resource&id=0');
  assert.equal(relative.response.status, 200, relative.text);
  assert.equal(relative.json.data.publicUrlAvailable, true);
  assert.equal(relative.text.includes('public_base_url_missing'), false);
  assert.deepEqual(
    relative.json.data.warnings.map((item: { code: string }) => item.code),
    [],
    '按请求 Host 推导时不应告警',
  );
}

/* --------------------- 内置端点协议 / 认证 / 错误 --------------------- */

test('内置 /mcp：Bearer-only、initialize/ping/通知/tools/list、参数与错误码、Token 撤销', async () => {
  const created = await createToken('resource', 0, { profile: 'full' });
  const token = created.plaintext;
  await assertMcpAuthRejections(token);
  await assertMcpProtocolBasics(token);
  await assertMcpToolErrors(token);
  await assertMcpTokenRevoked(created, token);
});

test('四 Profile tools/list：无 web_search，readonly 12、其余 21', async () => {
  for (const profile of ['readonly', 'builder', 'full', 'admin']) {
    const created = await createToken('resource', 0, {
      name: `profile-list-${profile}-${Date.now()}`,
      profile,
    });
    const listed = await rpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      { token: created.plaintext },
    );
    assert.equal(listed.response.status, 200, listed.text);
    const names = listed.json.result.tools.map((tool: Tool) => tool.name);
    assert.equal(names.length, profile === 'readonly' ? 12 : 21, profile);
    assert.equal(names.includes('web_search'), false, `${profile} 不含 web_search`);
    assert.equal(
      names.some((name: string) => name.startsWith('propose_')),
      false,
      `${profile} 不含写提案工具`,
    );
    const revoked = await api(`/api/v1/mcp/tokens/${created.item.id}`, { method: 'DELETE' });
    assert.equal(revoked.response.status, 204, revoked.text);
  }
});

async function assertMcpAuthRejections(token: string) {
  const unauthorized = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  assert.equal(unauthorized.response.status, 401, unauthorized.text);
  assert.match(unauthorized.response.headers.get('www-authenticate') || '', /Bearer/);
  assert.equal(unauthorized.json.error.data.error_code, 'unauthorized');

  const queryToken = await fetch(`${base}/mcp?token=${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  assert.equal(queryToken.status, 401);

  const wrongMethod = await fetch(`${base}/mcp`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(wrongMethod.status, 405);
  assert.match(wrongMethod.headers.get('allow') || '', /GET/);

  const wrongType = await rpc(
    { jsonrpc: '2.0', id: 1, method: 'ping' },
    {
      token,
      headers: { 'content-type': 'text/plain' },
    },
  );
  assert.equal(wrongType.response.status, 415);

  const tooLarge = await rpc(
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', pad: 'x'.repeat(1024 * 1024 + 10) }),
    { token },
  );
  assert.equal(tooLarge.response.status, 413);
}

async function assertMcpProtocolBasics(token: string) {
  const initialized = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize' }, { token });
  assert.equal(initialized.response.status, 200, initialized.text);
  assert.equal(initialized.json.result.serverInfo.name, 'subdeck');
  assert.equal(initialized.json.result.protocolVersion, '2025-06-18');
  assert.equal(initialized.json.result.capabilities.tools.listChanged, true);

  const ping = await rpc({ jsonrpc: '2.0', id: 2, method: 'ping' }, { token });
  assert.deepEqual(ping.json.result, {});

  const notification = await rpc(
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { token },
  );
  assert.equal(notification.response.status, 202);
  assert.equal(notification.text, '');

  const listed = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, { token });
  assert.equal(listed.response.status, 200, listed.text);
  assert.equal(listed.json.result.tools.length, 21);
  assert.equal(
    listed.json.result.tools.some((tool: Tool) => tool.name === 'web_search'),
    false,
    'web_search 不再出现在 tools/list',
  );
  assert.equal(
    listed.json.result.tools.some((tool: Tool) => tool.name.startsWith('propose_')),
    false,
  );
  assert.ok(
    listed.json.result.tools.every(
      (tool: Tool) => tool.inputSchema?.additionalProperties === false,
    ),
  );

  const badCursor = await rpc(
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/list',
      params: { cursor: Buffer.from('bad').toString('base64url') },
    },
    { token },
  );
  assert.equal(badCursor.json.error.code, -32602);
  assert.equal(badCursor.json.error.data.error_code, 'invalid_cursor');

  const unknownMethod = await rpc({ jsonrpc: '2.0', id: 5, method: 'resources/list' }, { token });
  assert.equal(unknownMethod.json.error.code, -32601);

  const parseError = await rpc('{', { token });
  assert.equal(parseError.response.status, 200);
  assert.equal(parseError.json.error.data.error_code, 'parse_error');

  const batch = await rpc([{ jsonrpc: '2.0', id: 6, method: 'ping' }], { token });
  assert.equal(batch.response.status, 400);
  assert.equal(batch.json.error.data.error_code, 'invalid_request');
}

async function assertMcpToolErrors(token: string) {
  const writeTool = await rpc(toolCall('propose_create_resource'), { token });
  assert.equal(writeTool.json.error.data.error_code, 'tool_disabled');

  const removedTool = await rpc(toolCall('web_search', { query: 'x' }), { token });
  assert.equal(removedTool.json.error.data.error_code, 'tool_not_found');

  const invalid = await rpc(toolCall('list_resources', { nope: 1 }), { token });
  assert.equal(invalid.json.error.code, -32602);
  assert.equal(invalid.json.error.data.error_code, 'invalid_arguments');

  const unsupported = await rpc(toolCall('validate_resource', { kind: 'nope', content: 'x' }), {
    token,
  });
  assert.equal(unsupported.response.status, 200, unsupported.text);
  assert.equal(unsupported.json.result.isError, true, unsupported.text);
  assert.match(unsupported.json.result.content[0].text, /unsupported_kind/);

  const ok = await rpc(toolCall('list_resources'), { token });
  assert.equal(ok.response.status, 200, ok.text);
  assert.equal(ok.json.result.isError, false);
  assert.equal(JSON.parse(ok.json.result.content[0].text).ok, true);
}

async function assertMcpTokenRevoked(created: TokenInfo, token: string) {
  const revoked = await api(`/api/v1/mcp/tokens/${created.item.id}`, {
    method: 'DELETE',
  });
  assert.equal(revoked.response.status, 204, revoked.text);
  const blocked = await rpc({ jsonrpc: '2.0', id: 7, method: 'ping' }, { token });
  assert.equal(blocked.response.status, 401, blocked.text);
}

test('内置 Token 工具范围：scope 外工具不可见且返回 tool_disabled', async () => {
  const created = await createToken('resource', 0, {
    profile: 'full',
    toolScope: ['list_resources'],
  });
  const listed = await rpc(
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    { token: created.plaintext },
  );
  assert.deepEqual(
    listed.json.result.tools.map((tool: Tool) => tool.name),
    ['list_resources'],
  );
  const blocked = await rpc(toolCall('list_aggregates'), { token: created.plaintext });
  assert.equal(blocked.json.error.data.error_code, 'tool_disabled', blocked.text);
  assert.equal(blocked.json.error.data.reason, 'token_scope');
});

/* --------------------------- 资源直连 --------------------------- */

test('资源直连：外部工具默认关闭、开启后 tools/list 与 tools/call 真实代理', async () => {
  const server = await createHttpResource('直连 HTTP', httpPort);
  assert.equal(server.directEnabled, false);
  assert.equal(server.directPath, `/mcp/s/${server.slug}`);

  const config = await enableResourceTools(server.id);
  assert.equal(config.toolCount, 2);
  assert.equal((config.notice ?? '').includes('默认关闭'), true);

  const tokenInfo = await createToken('resource', server.id);
  const pathName = `/mcp/s/${server.slug}`;
  const before = await rpc(
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    { token: tokenInfo.plaintext, pathName },
  );
  assert.equal(before.response.status, 403, before.text);
  assert.equal(before.json.error.data.error_code, 'endpoint_disabled');

  await setDirect(server.id, true);
  const listed = await rpc(
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { token: tokenInfo.plaintext, pathName },
  );
  assert.equal(listed.response.status, 200, listed.text);
  assert.deepEqual(listed.json.result.tools.map((tool: Tool) => tool.name).sort(), ['echo', 'sum']);
  assert.equal(listed.json.result.tools[0].name.startsWith('mcp_'), false);

  const called = await rpc(toolCall('sum', { a: 2, b: 3 }), {
    token: tokenInfo.plaintext,
    pathName,
  });
  assert.equal(called.response.status, 200, called.text);
  assert.equal(called.json.result.content[0].text, '5');

  const unknown = await rpc(toolCall('nope'), { token: tokenInfo.plaintext, pathName });
  assert.equal(unknown.json.error.data.error_code, 'tool_not_found');

  const checked = await api(`/api/v1/mcp/servers/${server.id}/actions/check`, { method: 'POST' });
  assert.equal(checked.response.status, 200, checked.text);
  assert.equal(checked.json.data.result.status, 'on');
  assert.equal(checked.json.data.result.toolCount, 2);

  // 资源 Token 不能访问内置端点 / 聚合端点。
  const cross = await rpc(
    { jsonrpc: '2.0', id: 3, method: 'ping' },
    { token: tokenInfo.plaintext },
  );
  assert.equal(cross.response.status, 403, cross.text);
  assert.equal(cross.json.error.data.error_code, 'token_endpoint_mismatch');

  await setDirect(server.id, false);
  const disabled = await rpc(
    { jsonrpc: '2.0', id: 4, method: 'ping' },
    { token: tokenInfo.plaintext, pathName },
  );
  assert.equal(disabled.response.status, 403);
  assert.equal(disabled.json.error.data.error_code, 'endpoint_disabled');
  await setDirect(server.id, true);
});

test('100 工具分页：nextCursor 偏移正确，非法 cursor 拒绝', async () => {
  const port = await freePort();
  const proc = spawn(process.execPath, [httpFixture, String(port), 'http', '150'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout.on('data', () => {});
  proc.stderr.on('data', () => {});
  mocks.push(proc);
  await waitForPort(port);

  try {
    const server = await createResource({
      name: '分页 HTTP',
      transport: 'http',
      url: `http://127.0.0.1:${port}/mcp`,
      allowPrivate: true,
      directEnabled: true,
      timeout: 5,
    });
    const config = await enableResourceTools(server.id);
    assert.equal(config.toolCount, 150);
    const tokenInfo = await createToken('resource', server.id);
    const pathName = `/mcp/s/${server.slug}`;

    const first = await rpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      { token: tokenInfo.plaintext, pathName },
    );
    assert.equal(first.response.status, 200, first.text);
    assert.equal(first.json.result.tools.length, 100);
    assert.ok(first.json.result.nextCursor);

    const second = await rpc(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: { cursor: first.json.result.nextCursor },
      },
      { token: tokenInfo.plaintext, pathName },
    );
    assert.equal(second.json.result.tools.length, 50);
    assert.equal(second.json.result.nextCursor, undefined);

    const invalid = await rpc(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/list',
        params: { cursor: Buffer.from('9999').toString('base64url') },
      },
      { token: tokenInfo.plaintext, pathName },
    );
    assert.equal(invalid.json.error.data.error_code, 'invalid_cursor');
  } finally {
    proc.kill('SIGKILL');
  }
});

/* ----------------------------- 聚合层 ----------------------------- */

test('聚合 0/2+ 成员：空前缀工具为空，成员工具名 <slug>__<tool>，停用成员隔离', async () => {
  const { aggregation, tokenInfo, pathName } = await createAggregationWithEmptyTools();
  const members = await addAggregationMembers(aggregation.id);
  await enableAllAggregationTools(aggregation.id);
  await assertAggregationToolNames(tokenInfo.plaintext, pathName, members);
  await assertAggregationToolCalls(tokenInfo.plaintext, pathName, members);
  await assertMemberDisableIsolation(aggregation.id, members, tokenInfo.plaintext, pathName);
  await assertAggregationTokenIsolation(tokenInfo.plaintext);
  await assertAggregationDeletion(aggregation.id, tokenInfo, pathName);
});

async function createAggregationWithEmptyTools() {
  const created = await api('/api/v1/mcp/aggregations', {
    method: 'POST',
    body: { name: '聚合测试', slug: 'agg-test' },
  });
  assert.equal(created.response.status, 201, created.text);
  const aggregation = created.json.data.aggregation;
  assert.equal(aggregation.slug, 'agg-test');

  const tokenInfo = await createToken('aggregation', aggregation.id);
  const pathName = `/mcp/g/${aggregation.slug}`;
  const empty = await rpc(
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    { token: tokenInfo.plaintext, pathName },
  );
  assert.equal(empty.response.status, 200, empty.text);
  assert.deepEqual(empty.json.result.tools, []);
  return { aggregation, tokenInfo, pathName };
}

async function addAggregationMembers(aggregationId: number): Promise<McpServer[]> {
  const members: McpServer[] = [];
  for (const name of ['成员一', '成员二']) {
    const result = await api(`/api/v1/mcp/aggregations/${aggregationId}/servers`, {
      method: 'POST',
      body: {
        name,
        transport: 'http',
        url: `http://127.0.0.1:${httpPort}/mcp`,
        allowPrivate: true,
        timeout: 3,
      },
    });
    assert.equal(result.response.status, 201, result.text);
    members.push(result.json.data.server);
  }
  assert.notEqual(members[0].slug, members[1].slug);
  return members;
}

async function enableAllAggregationTools(aggregationId: number) {
  const toolsConfig = await api(`/api/v1/mcp/aggregations/${aggregationId}/tools?refresh=true`);
  assert.equal(toolsConfig.response.status, 200, toolsConfig.text);
  assert.equal(toolsConfig.json.data.toolCount, 4);
  assert.equal(toolsConfig.json.data.enabledCount, 0);
  assert.ok(toolsConfig.json.data.tools.every((tool: Tool) => tool.name.includes('__')));
  const draft = Object.fromEntries(
    toolsConfig.json.data.tools.map((tool: Tool) => [tool.name, true]),
  );
  const saved = await api(`/api/v1/mcp/aggregations/${aggregationId}/tools`, {
    method: 'PUT',
    body: { tools: draft },
  });
  assert.equal(saved.response.status, 200, saved.text);
}

async function assertAggregationToolNames(token: string, pathName: string, members: McpServer[]) {
  const listed = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { token, pathName });
  assert.equal(listed.response.status, 200, listed.text);
  const names = listed.json.result.tools.map((tool: Tool) => tool.name);
  assert.deepEqual(
    names,
    [...names].sort((a, b) => a.localeCompare(b)),
  );
  for (const member of members) {
    assert.ok(names.includes(`${member.slug}__echo`));
    assert.ok(names.includes(`${member.slug}__sum`));
  }
}

async function assertAggregationToolCalls(token: string, pathName: string, members: McpServer[]) {
  const called = await rpc(toolCall(`${members[0].slug}__echo`, { text: 'hello' }), {
    token,
    pathName,
  });
  assert.equal(called.response.status, 200, called.text);
  assert.equal(called.json.result.content[0].text, 'hello');

  const noSeparator = await rpc(toolCall('echo'), { token, pathName });
  assert.equal(noSeparator.json.error.data.error_code, 'tool_not_found');
}

async function assertMemberDisableIsolation(
  aggregationId: number,
  members: McpServer[],
  token: string,
  pathName: string,
) {
  // 停用成员：工具从列表消失，调用返回 tool_not_found。
  const disabled = await api(`/api/v1/mcp/aggregations/${aggregationId}/servers/${members[0].id}`, {
    method: 'PUT',
    body: { enabled: false },
  });
  assert.equal(disabled.response.status, 200, disabled.text);
  const afterDisable = await rpc(
    { jsonrpc: '2.0', id: 3, method: 'tools/list' },
    { token, pathName },
  );
  assert.equal(
    afterDisable.json.result.tools.some((tool: Tool) =>
      tool.name.startsWith(`${members[0].slug}__`),
    ),
    false,
  );
  const disabledCall = await rpc(toolCall(`${members[0].slug}__echo`, { text: 'x' }), {
    token,
    pathName,
  });
  assert.equal(disabledCall.json.error.data.error_code, 'tool_not_found');
}

async function assertAggregationTokenIsolation(token: string) {
  // Token 不跨层：聚合 Token 访问资源端点被拒。
  const cross = await rpc(
    { jsonrpc: '2.0', id: 4, method: 'ping' },
    {
      token,
      pathName: '/mcp',
    },
  );
  assert.equal(cross.response.status, 403);
  assert.equal(cross.json.error.data.error_code, 'token_endpoint_mismatch');
}

async function assertAggregationDeletion(
  aggregationId: number,
  tokenInfo: TokenInfo,
  pathName: string,
) {
  // 删除需要确认；确认后端点 404。
  const noConfirm = await api(`/api/v1/mcp/aggregations/${aggregationId}`, { method: 'DELETE' });
  assert.equal(noConfirm.response.status, 400, noConfirm.text);
  assert.equal(noConfirm.json.error.code, 'confirmation_required');
  const removed = await api(`/api/v1/mcp/aggregations/${aggregationId}?confirm=true`, {
    method: 'DELETE',
  });
  assert.equal(removed.response.status, 204, removed.text);
  const gone = await rpc(
    { jsonrpc: '2.0', id: 5, method: 'ping' },
    {
      token: tokenInfo.plaintext,
      pathName,
    },
  );
  assert.equal(gone.response.status, 404, gone.text);
  assert.equal(gone.json.error.data.error_code, 'endpoint_not_found');
}

/* ------------------------------- 传输 ------------------------------- */

test('SSE 上游：真实握手、工具调用与错误映射', async () => {
  const server = await createResource({
    name: 'SSE 上游',
    transport: 'sse',
    url: `http://127.0.0.1:${ssePort}/sse`,
    allowPrivate: true,
    directEnabled: true,
    timeout: 3,
  });
  await enableResourceTools(server.id);
  const tokenInfo = await createToken('resource', server.id);
  const pathName = `/mcp/s/${server.slug}`;

  const listed = await rpc(
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    {
      token: tokenInfo.plaintext,
      pathName,
    },
  );
  assert.equal(listed.response.status, 200, listed.text);
  assert.deepEqual(listed.json.result.tools.map((tool: Tool) => tool.name).sort(), ['echo', 'sum']);
  const called = await rpc(toolCall('echo', { text: 'sse-ok' }), {
    token: tokenInfo.plaintext,
    pathName,
  });
  assert.equal(called.json.result.content[0].text, 'sse-ok');
});

test('WebSocket 上游：真实握手、JSON 帧调用', async () => {
  const server = await createResource({
    name: 'WS 上游',
    transport: 'ws',
    url: `ws://127.0.0.1:${wsPort}/`,
    allowPrivate: true,
    directEnabled: true,
    timeout: 3,
  });
  await enableResourceTools(server.id);
  const tokenInfo = await createToken('resource', server.id);
  const pathName = `/mcp/s/${server.slug}`;

  const listed = await rpc(
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    {
      token: tokenInfo.plaintext,
      pathName,
    },
  );
  assert.equal(listed.response.status, 200, listed.text);
  assert.deepEqual(listed.json.result.tools.map((tool: Tool) => tool.name).sort(), ['echo', 'sum']);
  const called = await rpc(toolCall('sum', { a: 4, b: 6 }), {
    token: tokenInfo.plaintext,
    pathName,
  });
  assert.equal(called.json.result.content[0].text, '10');
});

test('stdio 上游：正常调用、env 白名单、cwd 约束与无 shell', async () => {
  const server = await createStdioNormalServer();
  const { tokenInfo, pathName } = await prepareStdioEndpoint(server);
  await assertStdioToolResults(tokenInfo.plaintext, pathName);
  await assertStdioConfigRejections();
});

async function createStdioNormalServer() {
  const server = await createResource({
    name: 'stdio 正常',
    transport: 'stdio',
    command: process.execPath,
    args: [stdioFixture, 'normal'],
    env: [{ key: 'MOCK_ALLOWED', value: 'yes' }],
    directEnabled: true,
    timeout: 3,
  });
  assert.equal(server.transport, 'stdio');
  assert.equal(server.hasConfig, true);
  assert.equal(server.envCount, 1);
  return server;
}

async function prepareStdioEndpoint(server: McpServer) {
  const config = await enableResourceTools(server.id);
  assert.equal(config.toolCount, 6);
  assert.equal(
    config.tools.some((tool: Tool) => tool.name === 'cwd'),
    true,
  );
  const tokenInfo = await createToken('resource', server.id);
  const pathName = `/mcp/s/${server.slug}`;
  return { tokenInfo, pathName };
}

async function assertStdioToolResults(token: string, pathName: string) {
  const echo = await rpc(toolCall('echo', { text: 'stdio-ok' }), {
    token,
    pathName,
  });
  assert.equal(echo.response.status, 200, echo.text);
  assert.equal(echo.json.result.content[0].text, 'stdio-ok');

  const env = await rpc(toolCall('env'), { token, pathName });
  const envValues = JSON.parse(env.json.result.content[0].text);
  assert.equal(envValues.MOCK_ALLOWED, 'yes');
  assert.equal(envValues.MOCK_PARENT_SECRET, undefined, '不得继承无关父进程 env');
  assert.equal(envValues.PATH, '/usr/local/bin:/usr/bin:/bin');
  assert.equal(envValues.HOME, path.join(dataDir, 'mcp-home'));

  const cwd = await rpc(toolCall('cwd'), { token, pathName });
  assert.equal(cwd.json.result.content[0].text, path.join(dataDir, 'mcp-work'));
}

async function assertStdioConfigRejections() {
  // cwd 逃逸 / shell / -c 在配置阶段拒绝。
  const escape = await api('/api/v1/mcp/servers', {
    method: 'POST',
    body: {
      name: 'cwd 逃逸',
      transport: 'stdio',
      command: process.execPath,
      args: [stdioFixture, 'normal'],
      cwd: '/tmp',
    },
  });
  assert.equal(escape.response.status, 400, escape.text);
  assert.equal(escape.json.error.code, 'invalid_config');
  assert.ok(
    escape.json.error.fieldErrors.some(
      (item: FieldError) => item.path.endsWith('cwd') && item.message?.includes('cwd') === true,
    ),
    escape.text,
  );

  const shell = await api('/api/v1/mcp/servers', {
    method: 'POST',
    body: { name: 'shell', transport: 'stdio', command: '/bin/bash', args: [] },
  });
  assert.equal(shell.response.status, 400, shell.text);
  assert.equal(shell.json.error.code, 'unsafe_command');

  const dashC = await api('/api/v1/mcp/servers', {
    method: 'POST',
    body: { name: 'dash-c', transport: 'stdio', command: process.execPath, args: ['-c', 'x'] },
  });
  assert.equal(dashC.response.status, 400, dashC.text);
  assert.equal(dashC.json.error.code, 'unsafe_command');
}

test('stdio 超时/巨量输出/忽略 SIGTERM：错误映射且无残留进程', async () => {
  await assertStdioTimeout();
  await assertStdioOutputTooLarge();
  await assertStdioIgnoreSignalCleanup();
});

async function assertStdioTimeout() {
  const timeoutServer = await createResource({
    name: 'stdio 超时',
    transport: 'stdio',
    command: process.execPath,
    args: [stdioFixture, 'sleep'],
    directEnabled: true,
    timeout: 1,
  });
  await enableResourceTools(timeoutServer.id);
  const timeoutToken = await createToken('resource', timeoutServer.id);
  const timeoutPath = `/mcp/s/${timeoutServer.slug}`;
  const timedOut = await rpc(toolCall('slow'), {
    token: timeoutToken.plaintext,
    pathName: timeoutPath,
  });
  assert.equal(timedOut.response.status, 200, timedOut.text);
  assert.equal(timedOut.json.error.data.error_code, 'upstream_timeout');
}

async function assertStdioOutputTooLarge() {
  const hugeServer = await createResource({
    name: 'stdio 巨量输出',
    transport: 'stdio',
    command: process.execPath,
    args: [stdioFixture, 'normal'],
    directEnabled: true,
    timeout: 2,
  });
  await enableResourceTools(hugeServer.id);
  const hugeToken = await createToken('resource', hugeServer.id);
  const hugePath = `/mcp/s/${hugeServer.slug}`;
  const huge = await rpc(toolCall('huge'), { token: hugeToken.plaintext, pathName: hugePath });
  assert.equal(huge.response.status, 200, huge.text);
  assert.equal(huge.json.error?.data?.error_code, 'upstream_output_too_large', huge.text);
}

async function assertStdioIgnoreSignalCleanup() {
  const ignoreServer = await createResource({
    name: 'stdio 忽略 SIGTERM',
    transport: 'stdio',
    command: process.execPath,
    args: [stdioFixture, 'ignore'],
    directEnabled: true,
    timeout: 1,
  });
  await enableResourceTools(ignoreServer.id);
  const ignoreToken = await createToken('resource', ignoreServer.id);
  const ignorePath = `/mcp/s/${ignoreServer.slug}`;
  const ignored = await rpc(toolCall('slow'), {
    token: ignoreToken.plaintext,
    pathName: ignorePath,
  });
  assert.equal(ignored.json.error.data.error_code, 'upstream_timeout');

  // 等待 SIGTERM 宽限 2s + 调度，确认进程组被 SIGKILL。
  const deadline = Date.now() + 5000;
  let remaining: string[] = [];
  while (Date.now() < deadline) {
    const listing = execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' });
    remaining = listing
      .split('\n')
      .filter((line) => line.includes(stdioFixture) && line.includes(' ignore'));
    if (!remaining.length) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.deepEqual(remaining, [], `忽略 SIGTERM 的 stdio 进程仍在：${remaining.join(' | ')}`);
}

/* ------------------------- 限流 / SSE / 审计 ------------------------- */

test('Token 级限流：每分钟额度用尽返回 429 + Retry-After', async () => {
  const server = await createHttpResource('限流 HTTP', httpPort);
  await enableResourceTools(server.id);
  await setDirect(server.id, true);
  const tokenInfo = await createToken('resource', server.id, { rateLimit: 1 });
  const pathName = `/mcp/s/${server.slug}`;

  const first = await rpc(toolCall('sum', { a: 1, b: 1 }, 1), {
    token: tokenInfo.plaintext,
    pathName,
  });
  assert.equal(first.json.result?.content?.[0]?.text, '2', first.text);
  const second = await rpc(toolCall('sum', { a: 1, b: 1 }, 2), {
    token: tokenInfo.plaintext,
    pathName,
  });
  assert.equal(second.response.status, 429, second.text);
  assert.equal(second.json.error.data.error_code, 'rate_limited');
  assert.ok(Number(second.response.headers.get('retry-after')) >= 1);
});

test('GET 端点 SSE：endpoint 事件、工具变更广播、撤销 Token 关闭流', async () => {
  const created = await createToken('resource', 0, { profile: 'readonly' });
  const controller = new AbortController();
  const response = await fetch(`${base}/mcp`, {
    headers: { authorization: `Bearer ${created.plaintext}` },
    signal: controller.signal,
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /text\/event-stream/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-accel-buffering'), 'no');
  assert.ok(response.body, 'SSE 响应必须有 body');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const readUntil = async (needle: string, timeoutMs = 5000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (buffer.includes(needle)) return buffer;
      const read = await Promise.race([
        reader.read(),
        new Promise<{ done: boolean; value?: Uint8Array | null }>((resolve) =>
          setTimeout(() => resolve({ done: true, value: null }), 500),
        ),
      ]);
      if (read.value) buffer += decoder.decode(read.value, { stream: true });
      if (read.done && !read.value) break;
    }
    return buffer;
  };

  await readUntil('event: endpoint');
  assert.equal(buffer.includes('data: /mcp'), true);

  const toggled = await api('/api/v1/mcp/servers/0/tools', {
    method: 'PUT',
    body: { tools: { list_resources: false } },
  });
  assert.equal(toggled.response.status, 200, toggled.text);
  await readUntil('notifications/tools/list_changed');
  assert.match(buffer, /notifications\/tools\/list_changed/);
  await api('/api/v1/mcp/tools/actions/reset', { method: 'POST' });

  await api(`/api/v1/mcp/tokens/${created.item.id}`, {
    method: 'DELETE',
  });
  await readUntil('"reason":"token_revoked"');
  assert.match(buffer, /"reason":"token_revoked"/);
  controller.abort();
  await reader.cancel().catch(() => {});
});

test('审计：记录端点/Token/工具/耗时，参数密钥脱敏且不含明文 Token', async () => {
  const server = await createHttpResource('审计 HTTP', httpPort);
  await enableResourceTools(server.id);
  await setDirect(server.id, true);
  const tokenInfo = await createToken('resource', server.id);
  const pathName = `/mcp/s/${server.slug}`;
  await rpc(toolCall('echo', { query: 'token=audit-secret-value' }), {
    token: tokenInfo.plaintext,
    pathName,
  });

  const logs = await api('/api/v1/logs/audit?q=mcp.call&pageSize=100');
  assert.equal(logs.response.status, 200, logs.text);
  assert.ok(logs.json.data.length >= 1);
  const entry = logs.json.data.find(
    (item: AuditLogEntry) =>
      item.detail?.endpointSlug === server.slug && item.detail?.tool === 'echo',
  );
  assert.ok(entry, '缺少 mcp.call 审计');
  assert.equal(entry.detail.endpointType, 'resource');
  assert.equal(entry.detail.endpointId, server.id);
  assert.equal(entry.detail.endpointSlug, server.slug);
  assert.equal(entry.detail.token, tokenInfo.item.name);
  assert.equal(entry.detail.tokenId, tokenInfo.item.id);
  assert.equal(entry.detail.status, 'ok');
  assert.equal(typeof entry.detail.durationMs, 'number');
  assert.ok(Array.isArray(entry.detail.keys), JSON.stringify(entry.detail));
  assert.equal(logs.text.includes(tokenInfo.plaintext), false);
  assert.equal(logs.text.includes('audit-secret-value'), false);
});

/* --------------------- 跨层字段拒绝（A14 / D-01） --------------------- */

test('资源接口拒绝跨层关联字段：创建/更新 422 validation_failed，不静默忽略也不误拒直连开关', async () => {
  const beforeIds = await fetchMcpServerIds();
  await assertCamelAggregationIdRejected();
  await assertSnakeAggregationIdRejected();
  await assertOtherCrossLayerFieldsRejected();
  await assertNoResourcesWritten(beforeIds);
  await assertLegalResourceLifecycle();
});

async function fetchMcpServerIds() {
  const before = await api('/api/v1/mcp/servers');
  assert.equal(before.response.status, 200, before.text);
  return new Set<number>(before.json.data.map((item: McpServer) => item.id));
}

async function assertCamelAggregationIdRejected() {
  const camel = await api('/api/v1/mcp/servers', {
    method: 'POST',
    body: {
      name: '跨层资源-驼峰',
      slug: 'cross-layer-resource-camel',
      transport: 'http',
      url: 'https://example.com/mcp',
      aggregationId: 1,
    },
  });
  assert.equal(camel.response.status, 422, camel.text);
  assert.equal(camel.json.error.code, 'validation_failed');
  assert.ok(
    camel.json.error.fieldErrors.some((item: FieldError) => item.path.endsWith('aggregationId')),
  );
}

async function assertSnakeAggregationIdRejected() {
  const snake = await api('/api/v1/mcp/servers', {
    method: 'POST',
    body: {
      name: '跨层资源-下划线',
      slug: 'cross-layer-resource-snake',
      transport: 'http',
      url: 'https://example.com/mcp',
      aggregation_id: 1,
    },
  });
  assert.equal(snake.response.status, 422, snake.text);
  assert.equal(snake.json.error.code, 'validation_failed');
  assert.ok(
    snake.json.error.fieldErrors.some((item: FieldError) => item.path.endsWith('aggregation_id')),
  );
}

async function assertOtherCrossLayerFieldsRejected() {
  // 其余资源层禁止的成员/聚合关联字段同样拒绝。
  for (const [index, field] of [
    'aggregationServerId',
    'aggregation_server_id',
    'serverId',
    'server_id',
    'memberId',
    'member_id',
  ].entries()) {
    const result = await api('/api/v1/mcp/servers', {
      method: 'POST',
      body: {
        name: `跨层资源-${index}`,
        slug: `cross-layer-resource-${index}`,
        transport: 'http',
        url: 'https://example.com/mcp',
        [field]: 1,
      },
    });
    assert.equal(result.response.status, 422, result.text);
    assert.equal(result.json.error.code, 'validation_failed');
    assert.ok(result.json.error.fieldErrors.some((item: FieldError) => item.path.endsWith(field)));
  }
}

async function assertNoResourcesWritten(beforeIds: Set<number>) {
  const after = await api('/api/v1/mcp/servers');
  assert.equal(after.response.status, 200, after.text);
  assert.deepEqual(
    after.json.data.map((item: McpServer) => item.id).filter((id: number) => !beforeIds.has(id)),
    [],
    '被拒绝的创建不得写入任何资源',
  );
  assert.equal(after.text.includes('cross-layer-resource-camel'), false);
  assert.equal(after.text.includes('cross-layer-resource-snake'), false);
}

async function assertLegalResourceLifecycle() {
  // 合法资源创建不受影响；PUT 同样拒绝跨层字段，但允许资源层 directEnabled。
  const server = await createHttpResource('跨层校验资源', httpPort, { slug: 'cross-layer-valid' });
  const rejectedUpdate = await api(`/api/v1/mcp/servers/${server.id}`, {
    method: 'PUT',
    body: { aggregation_id: 2 },
  });
  assert.equal(rejectedUpdate.response.status, 422, rejectedUpdate.text);
  assert.equal(rejectedUpdate.json.error.code, 'validation_failed');
  assert.ok(
    rejectedUpdate.json.error.fieldErrors.some((item: FieldError) =>
      item.path.endsWith('aggregation_id'),
    ),
  );

  const legalUpdate = await api(`/api/v1/mcp/servers/${server.id}`, {
    method: 'PUT',
    body: { directEnabled: true },
  });
  assert.equal(legalUpdate.response.status, 200, legalUpdate.text);
  assert.equal(legalUpdate.json.data.server.directEnabled, true);

  const removed = await api(`/api/v1/mcp/servers/${server.id}`, { method: 'DELETE' });
  assert.equal(removed.response.status, 204, removed.text);
}

test('聚合接口拒绝资源/成员层字段：创建/更新 422 validation_failed，成员校验与合法创建不变', async () => {
  const beforeIds = await fetchMcpAggregationIds();
  await assertAggregationLayerFieldsRejected();
  await assertNoAggregationsWritten(beforeIds);
  const aggregation = await createAggregationForCrossLayerCheck();
  await assertAggregationUpdateRules(aggregation);
  await assertMemberCrossLayerRejected(aggregation);
  await assertLegalMemberAndDelete(aggregation);
});

async function fetchMcpAggregationIds() {
  const before = await api('/api/v1/mcp/aggregations');
  assert.equal(before.response.status, 200, before.text);
  return new Set<number>(before.json.data.map((item: Aggregation) => item.id));
}

async function assertAggregationLayerFieldsRejected() {
  for (const [index, field] of [
    'resourceId',
    'resource_id',
    'serverId',
    'server_id',
    'memberId',
    'member_id',
  ].entries()) {
    const result = await api('/api/v1/mcp/aggregations', {
      method: 'POST',
      body: {
        name: `跨层聚合-${index}`,
        slug: `cross-layer-agg-${index}`,
        [field]: 1,
      },
    });
    assert.equal(result.response.status, 422, result.text);
    assert.equal(result.json.error.code, 'validation_failed');
    assert.ok(result.json.error.fieldErrors.some((item: FieldError) => item.path.endsWith(field)));
  }
}

async function assertNoAggregationsWritten(beforeIds: Set<number>) {
  const afterCreate = await api('/api/v1/mcp/aggregations');
  assert.equal(afterCreate.response.status, 200, afterCreate.text);
  assert.deepEqual(
    afterCreate.json.data
      .map((item: Aggregation) => item.id)
      .filter((id: number) => !beforeIds.has(id)),
    [],
    '被拒绝的创建不得写入任何聚合',
  );
}

async function createAggregationForCrossLayerCheck() {
  // 合法创建 201、合法更新 200；PUT 携带资源层字段 400。
  const created = await api('/api/v1/mcp/aggregations', {
    method: 'POST',
    body: { name: '跨层校验聚合', slug: 'cross-layer-valid-agg' },
  });
  assert.equal(created.response.status, 201, created.text);
  return created.json.data.aggregation;
}

async function assertAggregationUpdateRules(aggregation: Aggregation) {
  const rejectedUpdate = await api(`/api/v1/mcp/aggregations/${aggregation.id}`, {
    method: 'PUT',
    body: { resourceId: 1 },
  });
  assert.equal(rejectedUpdate.response.status, 422, rejectedUpdate.text);
  assert.equal(rejectedUpdate.json.error.code, 'validation_failed');
  assert.ok(
    rejectedUpdate.json.error.fieldErrors.some((item: FieldError) =>
      item.path.endsWith('resourceId'),
    ),
  );

  const legalUpdate = await api(`/api/v1/mcp/aggregations/${aggregation.id}`, {
    method: 'PUT',
    body: { name: '跨层校验聚合-改名' },
  });
  assert.equal(legalUpdate.response.status, 200, legalUpdate.text);
  assert.equal(legalUpdate.json.data.aggregation.name, '跨层校验聚合-改名');
}

async function assertMemberCrossLayerRejected(aggregation: Aggregation) {
  // 成员接口既有校验保持不变：resourceId / aggregationId 均 422 validation_failed。
  for (const field of ['resourceId', 'aggregationId']) {
    const memberRejected = await api(`/api/v1/mcp/aggregations/${aggregation.id}/servers`, {
      method: 'POST',
      body: {
        name: `跨层成员-${field}`,
        transport: 'http',
        url: `http://127.0.0.1:${httpPort}/mcp`,
        allowPrivate: true,
        [field]: 1,
      },
    });
    assert.equal(memberRejected.response.status, 422, memberRejected.text);
    assert.equal(memberRejected.json.error.code, 'validation_failed');
    assert.ok(
      memberRejected.json.error.fieldErrors.some((item: FieldError) => item.path.endsWith(field)),
    );
  }
}

async function assertLegalMemberAndDelete(aggregation: Aggregation) {
  // 合法成员创建仍 201。
  const member = await api(`/api/v1/mcp/aggregations/${aggregation.id}/servers`, {
    method: 'POST',
    body: {
      name: '合法成员',
      transport: 'http',
      url: `http://127.0.0.1:${httpPort}/mcp`,
      allowPrivate: true,
      timeout: 3,
    },
  });
  assert.equal(member.response.status, 201, member.text);

  const removed = await api(`/api/v1/mcp/aggregations/${aggregation.id}?confirm=true`, {
    method: 'DELETE',
  });
  assert.equal(removed.response.status, 204, removed.text);
}
