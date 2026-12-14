import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { startSyntheticInstance } from './helpers/p2cd-instance.ts';
import { generateSecretKey } from '../src/platform/crypto.js';

type Instance = Awaited<ReturnType<typeof startSyntheticInstance>>;
type HttpResult = Awaited<ReturnType<Instance['request']>>;
type RequestOptions = {
  method?: string;
  body?: unknown;
  rawBody?: unknown;
  headers?: Record<string, string>;
  auth?: boolean;
};
type InstanceWithRequest = Omit<Instance, 'request'> & {
  request: (pathname: string, options?: RequestOptions) => Promise<HttpResult>;
};
type MockServer = {
  calls: unknown[];
  url: string;
  close: () => Promise<void>;
};
type AuditDetail = {
  status?: string;
  errorCode?: string;
  tool?: string;
  truncated?: boolean;
  argumentKeys: string[];
  serverId?: number;
};
type AuditRecord = {
  action?: string;
  target_type?: string;
  target_id?: number | null;
  detail: AuditDetail;
};
type Item = { path: string };

/*
 * MCP 工具试调用路由与执行边界。
 *
 * 使用临时实例（随机端口、临时 DATA_DIR、随机管理员密码）与 127.0.0.1
 * 上游 mock，只验证会话鉴权、工具校验、确认、超时、截断与审计脱敏。
 */

const suffix = crypto.randomBytes(3).toString('hex');

// 3.0 空库不生成 secret.key；MCP 端点配置加密需要配对 key（见 schema-3.0 §9）。
function instanceDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-test-call-'));
  generateSecretKey(path.join(dir, 'secret.key'));
  return dir;
}

const TOOLS = [
  {
    name: 'echo',
    description: 'Echo text',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'sum',
    description: 'Sum two integers',
    inputSchema: { type: 'object', properties: { a: { type: 'integer' }, b: { type: 'integer' } } },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'slow',
    description: 'Delay before returning',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'disabled',
    description: 'Never enabled during the test',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'big',
    description: 'Returns a large payload',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'fetch_url',
    description: 'Fetch URL content',
    inputSchema: { type: 'object', properties: { size: { type: 'integer' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'fetch_raw',
    description: 'Fetch raw content',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
];

let instance: InstanceWithRequest | null = null;
let instanceDir = '';
let mock: MockServer | null = null;
let origin = '';
let resourceId = 0;
let tokenId = 0;

function sendJson(res: http.ServerResponse, payload: unknown, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body;
}

function createMockHandler(calls: unknown[]) {
  return async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const body = await readBody(req);
    let message;
    try {
      message = JSON.parse(body);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (message.method === 'initialize') {
      sendJson(res, {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'mock-test-call', version: '1.0.0' },
        },
      });
      return;
    }
    if (message.method === 'notifications/initialized') {
      res.writeHead(202).end();
      return;
    }
    if (message.method === 'tools/list') {
      sendJson(res, { jsonrpc: '2.0', id: message.id, result: { tools: TOOLS } });
      return;
    }
    if (message.method === 'tools/call') {
      calls.push(message.params);
      if (message.params?.name === 'slow') {
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      let text = `ok:${message.params?.name}`;
      if (message.params?.name === 'big' || message.params?.name === 'fetch_raw') {
        text = 'x'.repeat(70 * 1024);
      } else if (message.params?.name === 'fetch_url') {
        const size = Number(message.params?.arguments?.size) || 70 * 1024;
        text = 'u'.repeat(size);
      }
      sendJson(res, {
        jsonrpc: '2.0',
        id: message.id,
        result: { content: [{ type: 'text', text }] },
      });
      return;
    }
    res.writeHead(202).end();
  };
}

async function startMock(): Promise<MockServer> {
  const calls: unknown[] = [];
  const server = http.createServer(createMockHandler(calls));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as { port: number };
  return {
    calls,
    url: `http://127.0.0.1:${port}/mcp`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function expectJson(result: HttpResult, status: number, label: string) {
  assert.equal(result.status, status, `${label} status`);
  assert.match(result.headers['content-type'] || '', /^application\/json/, label);
  return result.body;
}

function expectCode(result: HttpResult, status: number, code: string, label: string) {
  const body = expectJson(result, status, label);
  assert.equal(body?.error?.code, code, label);
  return body;
}

function call(pathname: string, options: RequestOptions = {}) {
  return requireInstance().request(pathname, options);
}

async function expectInvalidParams(body: unknown, label: string, pathSuffix = 'tool') {
  const result = await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
    method: 'POST',
    body,
  });
  assert.equal(result.status, 400, `${label} status`);
  assert.equal(result.body?.error?.code, 'invalid_params', label);
  assert.ok(
    result.body.error.fieldErrors.some((item: { path: string }) => item.path.endsWith(pathSuffix)),
    label,
  );
}

async function expectSchemaInvalid(body: unknown, pathSuffix: string, label: string) {
  const result = await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
    method: 'POST',
    body,
  });
  assert.equal(result.status, 422, `${label} status`);
  assert.equal(result.body?.error?.code, 'validation_failed', label);
  assert.ok(
    result.body.error.fieldErrors.some((item: { path: string }) => item.path.endsWith(pathSuffix)),
    label,
  );
}

async function expectTimeoutInvalid(timeoutMs: unknown, label: string) {
  const body = expectCode(
    await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
      method: 'POST',
      body: { tool: 'echo', arguments: {}, timeoutMs },
    }),
    422,
    'validation_failed',
    label,
  );
  assert.ok(
    body.error.fieldErrors.some((item: { path: string }) => item.path.endsWith('timeoutMs')),
    `${label} field`,
  );
  return body;
}

function requireInstance(): InstanceWithRequest {
  assert.ok(instance, '实例必须已启动');
  return instance;
}

function requireMock(): MockServer {
  assert.ok(mock, 'mock 必须已启动');
  return mock;
}

function requireAudit(): AuditRecord {
  const audit = latestAudit();
  assert.ok(audit, '必须存在 mcp.test_call 审计');
  return audit;
}

function latestAudit(): AuditRecord | null {
  const row = requireInstance().query.get(
    "SELECT action, target_type, target_id, target_name, detail FROM audit_logs WHERE action = 'mcp.test_call' ORDER BY id DESC LIMIT 1",
  );
  if (!row) return null;
  let detail;
  try {
    detail = JSON.parse(row.detail as string);
  } catch {
    detail = {};
  }
  return { ...row, detail } as AuditRecord;
}

function auditCount() {
  return Number(
    requireInstance().query.get(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'mcp.test_call'",
    ).n,
  );
}

function expectDeniedAudit(
  {
    errorCode,
    tool = '',
    argumentKeys,
  }: { errorCode: string; tool?: string; argumentKeys?: string[] },
  label = 'denied',
) {
  const audit = requireAudit();
  assert.ok(audit, `${label} 审计`);
  assert.equal(audit.detail.status, 'denied', label);
  assert.equal(audit.detail.errorCode, errorCode, label);
  assert.equal(audit.detail.tool, tool, label);
  assert.equal(audit.detail.truncated, false, label);
  if (argumentKeys !== undefined) assert.deepEqual(audit.detail.argumentKeys, argumentKeys, label);
  return audit;
}

async function startInstance(): Promise<InstanceWithRequest> {
  return startSyntheticInstance({
    env: { SUBDECK_SYNTHETIC_ALLOW_ORIGIN: origin },
    dataDir: instanceDir,
    cleanup: false,
  }) as Promise<InstanceWithRequest>;
}

/** 试调用路由限流 10 次/分钟/IP；每个用例换新进程以隔离限流桶，数据目录保持不变。 */
async function renewInstance() {
  if (instance) await instance.dispose();
  instance = await startInstance();
  await instance.login();
}

test.before(async () => {
  mock = await startMock();
  origin = requireMock().url.replace(/\/mcp$/, '');
  instanceDir = instanceDataDir();
  instance = await startInstance();
  await instance.login();
  const created = await call('/api/v1/mcp/servers', {
    method: 'POST',
    body: {
      name: `试调用资源 ${suffix}`,
      slug: `tc-${suffix}`,
      transport: 'http',
      url: requireMock().url,
      allowPrivate: true,
      directEnabled: true,
      timeout: 2,
    },
  });
  const createdBody = expectJson(created, 201, '创建资源');
  resourceId = createdBody.data.server.id;
  expectJson(
    await call(`/api/v1/mcp/servers/${resourceId}/actions/check`, { method: 'POST' }),
    200,
    '检查资源',
  );
  expectJson(
    await call(`/api/v1/mcp/servers/${resourceId}/tools`, {
      method: 'PUT',
      body: {
        tools: {
          echo: true,
          sum: true,
          slow: false,
          big: false,
          fetch_url: false,
          fetch_raw: false,
        },
      },
    }),
    200,
    '启用工具',
  );
  const token = await call(`/api/v1/mcp/servers/${resourceId}/tokens`, {
    method: 'POST',
    body: { name: `试调用 Token ${suffix}` },
  });
  tokenId = expectJson(token, 201, '创建 Token').data.item.id;
});

test.after(async () => {
  if (instance) await instance.dispose();
  if (mock) await mock.close();
  if (instanceDir) fs.rmSync(instanceDir, { recursive: true, force: true });
});

test('试调用会话鉴权：未登录或仅 Bearer 均 401', async () => {
  await renewInstance();
  const unauth = await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
    method: 'POST',
    body: { tool: 'echo', arguments: {} },
    auth: false,
  });
  assert.equal(unauth.status, 401);
  const bearer = await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
    method: 'POST',
    body: { tool: 'echo', arguments: {} },
    auth: false,
    headers: { authorization: 'Bearer fake-token' },
  });
  assert.equal(bearer.status, 401);
});

test('试调用端点范围：id=0 明确不支持，未知 id 404', async () => {
  await renewInstance();
  expectCode(
    await call('/api/v1/mcp/servers/0/actions/test-call', {
      method: 'POST',
      body: { tool: 'echo', arguments: {} },
    }),
    400,
    'builtin_not_supported',
    '内置端点',
  );
  expectCode(
    await call('/api/v1/mcp/servers/999999/actions/test-call', {
      method: 'POST',
      body: { tool: 'echo', arguments: {} },
    }),
    404,
    'not_found',
    '未知资源',
  );
});

test('试调用参数边界：非法 JSON / 数组 / null / 超限请求体', async () => {
  await renewInstance();
  expectJson(
    await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
      method: 'POST',
      rawBody: '{bad',
      headers: { 'content-type': 'application/json' },
    }),
    400,
    '非法 JSON',
  );
  await expectSchemaInvalid({ tool: 'echo', arguments: [] }, 'arguments', '数组参数');
  await expectSchemaInvalid({ tool: 'echo', arguments: null }, 'arguments', 'null 参数');
  const huge = JSON.stringify({ tool: 'echo', arguments: { text: 'x'.repeat(300 * 1024) } });
  assert.equal(
    (
      await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
        method: 'POST',
        rawBody: huge,
        headers: { 'content-type': 'application/json' },
      })
    ).status,
    413,
    '请求体超过 256KB',
  );
  await expectTimeoutInvalid(1.5, '非整数超时');
  await expectTimeoutInvalid('abc', '非数字超时');
  await expectTimeoutInvalid(true, '布尔超时');
  await expectTimeoutInvalid({}, '对象超时');
  await expectInvalidParams({ arguments: {} }, '缺少工具名');
});

test('timeoutMs 上界由服务夹取；非法类型/低于下界由契约 422 拒绝', async () => {
  await renewInstance();
  const beforeCalls = requireMock().calls.length;
  const capped = expectJson(
    await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
      method: 'POST',
      body: { tool: 'echo', arguments: {}, timeoutMs: 300001 },
    }),
    200,
    '上界 300001',
  );
  assert.equal(capped.data.ok, true);
  assert.equal(requireMock().calls.length, beforeCalls + 1, '上界夹取后仍应发起上游调用');
  for (const [label, timeoutMs] of [
    ['下界 0', 0],
    ['负整数', -100],
    ['null', null],
    ['字符串', '500'],
    ['小数', 1.5],
    ['布尔', true],
  ] as const) {
    await expectTimeoutInvalid(timeoutMs, label);
  }
  assert.equal(requireMock().calls.length, beforeCalls + 1, '被契约拒绝的请求不得调用上游');
});

test('试调用工具校验：未知 / 未启用不发起上游调用', async () => {
  await renewInstance();
  const beforeCalls = requireMock().calls.length;
  expectCode(
    await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
      method: 'POST',
      body: { tool: 'missing', arguments: {}, confirm: true },
    }),
    400,
    'tool_not_found',
    '未知工具',
  );
  expectCode(
    await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
      method: 'POST',
      body: { tool: 'slow', arguments: {}, confirm: true },
    }),
    400,
    'tool_disabled',
    '未启用工具',
  );
  assert.equal(requireMock().calls.length, beforeCalls, '校验失败不得调用上游');
});

test('未被有效资源定位的请求不写试调用审计：401 / 内置 id=0 / 未知 id', async () => {
  await renewInstance();
  const before = auditCount();
  assert.equal(
    (
      await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
        method: 'POST',
        body: { tool: 'echo', arguments: { text: 'no-audit' } },
        auth: false,
      })
    ).status,
    401,
    '未登录',
  );
  expectCode(
    await call('/api/v1/mcp/servers/0/actions/test-call', {
      method: 'POST',
      body: { tool: 'echo', arguments: {} },
    }),
    400,
    'builtin_not_supported',
    '内置端点',
  );
  expectCode(
    await call('/api/v1/mcp/servers/999999/actions/test-call', {
      method: 'POST',
      body: { tool: 'echo', arguments: {} },
    }),
    404,
    'not_found',
    '未知资源',
  );
  assert.equal(auditCount(), before, '401/内置/未知服务器不得写 mcp.test_call');
});

test('请求体解析/契约校验拒绝不写试调用审计', async () => {
  await renewInstance();
  const before = auditCount();
  const invalid = await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
    method: 'POST',
    rawBody: '{bad',
    headers: { 'content-type': 'application/json' },
  });
  assert.equal(invalid.status, 400, '非法 JSON');

  const huge = JSON.stringify({ tool: 'echo', arguments: { text: 'x'.repeat(300 * 1024) } });
  const tooLarge = await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
    method: 'POST',
    rawBody: huge,
    headers: { 'content-type': 'application/json' },
  });
  assert.equal(tooLarge.status, 413, '请求体超过 256KB');

  await expectSchemaInvalid({ tool: 'echo', arguments: [] }, 'arguments', '数组参数');
  await expectSchemaInvalid({ tool: 'echo', arguments: null }, 'arguments', 'null 参数');
  assert.equal(auditCount(), before, '解析/契约拒绝发生在服务层之前，不得写 mcp.test_call');
});

test('工具/确认校验被拒写 denied 审计，参数键名截断且值不泄漏', async () => {
  await renewInstance();
  const beforeCalls = requireMock().calls.length;
  const secret = 'should-not-leak';
  const longKey = 'k'.repeat(70);
  const manyArgs = { [longKey]: secret };
  for (let index = 0; index < 15; index += 1) manyArgs[`key${index}`] = 'v';
  expectCode(
    await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
      method: 'POST',
      body: { tool: 'sum', arguments: manyArgs },
    }),
    400,
    'confirmation_required',
    '参数键名上限',
  );
  const audit = requireAudit();
  assert.equal(audit.detail.status, 'denied');
  assert.equal(audit.detail.tool, 'sum');
  assert.equal(audit.detail.argumentKeys.length, 12, '最多记录 12 个参数键');
  assert.equal(audit.detail.argumentKeys[0].length, 64, '键名截断到 64 字符');
  assert.ok(
    audit.detail.argumentKeys.every((key: string) => key.length <= 64),
    '每个键名不超过 64 字符',
  );
  assert.equal(JSON.stringify(audit.detail).includes(secret), false, '参数值不得进入审计');
  assert.equal(JSON.stringify(audit.detail).includes('visible-key'), false);

  for (const [label, payload, errorCode, tool] of [
    ['未知工具', { tool: 'missing', arguments: {}, confirm: true }, 'tool_not_found', 'missing'],
    ['未启用工具', { tool: 'slow', arguments: {}, confirm: true }, 'tool_disabled', 'slow'],
    ['未确认写工具', { tool: 'sum', arguments: { a: 1, b: 2 } }, 'confirmation_required', 'sum'],
  ] as const) {
    expectCode(
      await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
        method: 'POST',
        body: payload,
      }),
      400,
      errorCode,
      label,
    );
    expectDeniedAudit({ errorCode, tool }, label);
  }
  assert.deepEqual(requireAudit().detail.argumentKeys, ['a', 'b'], '确认拒绝仍记录键名');
  assert.equal(requireMock().calls.length, beforeCalls, '所有被拒请求不得调用上游');
});

test('成功试调用仍写 ok 审计，不被 denied 逻辑覆盖', async () => {
  await renewInstance();
  const ok = expectJson(
    await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
      method: 'POST',
      body: { tool: 'echo', arguments: { text: 'audit-ok' } },
    }),
    200,
    '成功试调用',
  );
  assert.equal(ok.data.ok, true);
  let audit = requireAudit();
  assert.equal(audit.detail.status, 'ok');
  assert.equal(audit.detail.errorCode, '');
  assert.equal(audit.detail.truncated, false);
  assert.deepEqual(audit.detail.argumentKeys, ['text']);

  expectCode(
    await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
      method: 'POST',
      body: { tool: 'missing', arguments: {} },
    }),
    400,
    'tool_not_found',
    '被拒后',
  );
  audit = requireAudit();
  assert.equal(audit.detail.status, 'denied');

  assert.equal(
    (
      await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
        method: 'POST',
        body: { tool: 'echo', arguments: {} },
      })
    ).status,
    200,
    '再次成功',
  );
  audit = requireAudit();
  assert.equal(audit.detail.status, 'ok');
  assert.deepEqual(audit.detail.argumentKeys, []);
});

test('非只读工具必须 confirm，确认后成功；只读工具免确认', async () => {
  await renewInstance();
  const beforeCalls = requireMock().calls.length;
  expectCode(
    await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
      method: 'POST',
      body: { tool: 'sum', arguments: { a: 1, b: 2 } },
    }),
    400,
    'confirmation_required',
    '写工具未确认',
  );
  assert.equal(requireMock().calls.length, beforeCalls, '未确认不得调用上游');

  const confirmed = expectJson(
    await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
      method: 'POST',
      body: { tool: 'sum', arguments: { a: 1, b: 2 }, confirm: true },
    }),
    200,
    '写工具确认后调用',
  );
  assert.equal(confirmed.data.ok, true);
  assert.equal(confirmed.data.tool.name, 'sum');
  assert.equal(typeof confirmed.data.durationMs, 'number');
  assert.equal(confirmed.data.truncated, false);

  const readonly = expectJson(
    await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
      method: 'POST',
      body: { tool: 'echo', arguments: { text: 'hello-secret-value' } },
    }),
    200,
    '只读工具免确认',
  );
  assert.equal(readonly.data.ok, true);
  assert.equal(readonly.data.tool.name, 'echo');

  const audit = requireAudit();
  assert.ok(audit, '试调用必须写审计');
  assert.equal(audit.action, 'mcp.test_call');
  assert.equal(audit.target_type, 'mcp');
  assert.equal(Number(audit.target_id), resourceId);
  assert.equal(audit.detail.serverId, resourceId);
  assert.equal(audit.detail.tool, 'echo');
  assert.equal(audit.detail.status, 'ok');
  assert.equal(audit.detail.errorCode, '');
  assert.equal(audit.detail.truncated, false);
  assert.deepEqual(audit.detail.argumentKeys, ['text']);
  assert.equal(audit.detail.argumentKeys.includes('hello-secret-value'), false);
  assert.equal(String(audit.detail.argumentKeys).includes('hello-secret-value'), false);
  assert.equal(JSON.stringify(audit.detail).includes('hello-secret-value'), false);
  assert.equal(JSON.stringify(audit.detail).includes(requireMock().url), false);
});

test('试调用超时返回 200 结果码并审计 timeout', async () => {
  await renewInstance();
  expectJson(
    await call(`/api/v1/mcp/servers/${resourceId}/tools`, {
      method: 'PUT',
      body: { tools: { slow: true } },
    }),
    200,
    '启用慢工具',
  );
  for (const timeoutMs of [1]) {
    const result = expectJson(
      await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
        method: 'POST',
        body: { tool: 'slow', arguments: {}, timeoutMs },
      }),
      200,
      `超时试调用 timeoutMs=${timeoutMs}`,
    );
    assert.equal(result.data.ok, false);
    assert.equal(result.data.errorCode, 'timeout');
    assert.ok(result.data.durationMs >= 900, `timeoutMs=${timeoutMs} 应夹到 1000ms 后触发超时`);
  }
  const audit = requireAudit();
  assert.equal(audit.detail.status, 'timeout');
  assert.equal(audit.detail.errorCode, 'timeout');
});

test('结果默认截断到 20,000 字符，审计只记 truncated', async () => {
  await renewInstance();
  expectJson(
    await call(`/api/v1/mcp/servers/${resourceId}/tools`, {
      method: 'PUT',
      body: { tools: { big: true } },
    }),
    200,
    '启用大结果工具',
  );
  const result = expectJson(
    await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
      method: 'POST',
      body: { tool: 'big', arguments: {} },
    }),
    200,
    '截断试调用',
  );
  assert.equal(result.data.ok, true);
  assert.equal(result.data.truncated, true);
  assert.ok(result.data.resultChars >= 70 * 1024);
  assert.equal(String(result.data.result).length, 20_000);
  assert.match(result.data.notice, /20000 字符/);
  const audit = requireAudit();
  assert.equal(audit.detail.truncated, true);
  assert.equal(JSON.stringify(audit.detail).includes('xxxxxxxxxx'), false);
});

test('fetch_url / fetch_raw 截断上限为 64,000 字符', async () => {
  await renewInstance();
  expectJson(
    await call(`/api/v1/mcp/servers/${resourceId}/tools`, {
      method: 'PUT',
      body: { tools: { fetch_url: true, fetch_raw: true } },
    }),
    200,
    '启用抓取工具',
  );
  const medium = expectJson(
    await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
      method: 'POST',
      body: { tool: 'fetch_url', arguments: { size: 30_000 } },
    }),
    200,
    'fetch_url 30K 不截断',
  );
  assert.equal(medium.data.truncated, false);
  assert.ok(medium.data.resultChars >= 30_000, '30K 内容超过默认 20K 上限但未触发截断');
  assert.ok(medium.data.resultChars < 64_000);
  const mediumText = JSON.stringify(medium.data.result);
  assert.equal(mediumText.includes('u'.repeat(30_000)), true);
  assert.equal(mediumText.length, medium.data.resultChars);

  const urlCapped = expectJson(
    await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
      method: 'POST',
      body: { tool: 'fetch_url', arguments: {} },
    }),
    200,
    'fetch_url 70K 截断',
  );
  assert.equal(urlCapped.data.truncated, true);
  assert.equal(String(urlCapped.data.result).length, 64_000);
  assert.match(urlCapped.data.notice, /64000 字符/);

  const rawCapped = expectJson(
    await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
      method: 'POST',
      body: { tool: 'fetch_raw', arguments: {} },
    }),
    200,
    'fetch_raw 70K 截断',
  );
  assert.equal(rawCapped.data.truncated, true);
  assert.equal(String(rawCapped.data.result).length, 64_000);
});

test('服务器停用不阻断试调用，且试调用不更新 Token 使用时间', async () => {
  await renewInstance();
  expectJson(
    await call(`/api/v1/mcp/servers/${resourceId}`, { method: 'PUT', body: { enabled: false } }),
    200,
    '停用资源',
  );
  const result = expectJson(
    await call(`/api/v1/mcp/servers/${resourceId}/actions/test-call`, {
      method: 'POST',
      body: { tool: 'echo', arguments: {} },
    }),
    200,
    '停用后试调用',
  );
  assert.equal(result.data.ok, true);
  const token = requireInstance().query.get('SELECT last_used_at FROM mcp_tokens WHERE id = ?', [
    tokenId,
  ]);
  assert.equal(token.last_used_at, null);
});

test('外部 Token 工具范围：未启用/未知工具 400，Token 不创建', async () => {
  await renewInstance();
  const before = Number(
    requireInstance().query.get('SELECT COUNT(*) AS n FROM mcp_tokens WHERE endpoint_id = ?', [
      resourceId,
    ]).n,
  );
  const disabled = expectCode(
    await call(`/api/v1/mcp/servers/${resourceId}/tokens`, {
      method: 'POST',
      body: { name: `禁用范围 ${suffix}`, toolScope: ['disabled'] },
    }),
    400,
    'tool_disabled',
    '未启用工具范围',
  );
  assert.equal(disabled.error.fieldErrors[0].path, 'body.toolScope');
  const unknown = expectCode(
    await call(`/api/v1/mcp/servers/${resourceId}/tokens`, {
      method: 'POST',
      body: { name: `未知范围 ${suffix}`, toolScope: ['missing'] },
    }),
    400,
    'unknown_tool',
    '未知工具范围',
  );
  assert.equal(unknown.error.fieldErrors[0].path, 'body.toolScope');
  const after = Number(
    requireInstance().query.get('SELECT COUNT(*) AS n FROM mcp_tokens WHERE endpoint_id = ?', [
      resourceId,
    ]).n,
  );
  assert.equal(after, before, '校验失败不得创建 Token');
});

test('空白 toolScope 由契约 422 拒绝：资源与聚合均不创建 Token', async () => {
  const resourceBefore = Number(
    requireInstance().query.get(
      'SELECT COUNT(*) AS n FROM mcp_tokens WHERE endpoint_type = ? AND endpoint_id = ?',
      ['resource', resourceId],
    ).n,
  );
  const resourceBody = expectCode(
    await call(`/api/v1/mcp/servers/${resourceId}/tokens`, {
      method: 'POST',
      body: { name: `空白范围资源 ${suffix}`, toolScope: [' ', ''] },
    }),
    422,
    'validation_failed',
    '资源空白范围',
  );
  assert.ok(
    resourceBody.error.fieldErrors.some((item: Item) => item.path.startsWith('body.toolScope')),
    '资源空白范围字段定位',
  );
  const resourceAfter = Number(
    requireInstance().query.get(
      'SELECT COUNT(*) AS n FROM mcp_tokens WHERE endpoint_type = ? AND endpoint_id = ?',
      ['resource', resourceId],
    ).n,
  );
  assert.equal(resourceAfter, resourceBefore, '资源空白范围不得创建 Token');

  const created = expectJson(
    await call('/api/v1/mcp/aggregations', {
      method: 'POST',
      body: { name: `空白范围聚合 ${suffix}`, slug: `blank-agg-${suffix}` },
    }),
    201,
    '创建聚合',
  );
  const aggregationId = created.data.aggregation.id;
  const aggregationBody = expectCode(
    await call(`/api/v1/mcp/aggregations/${aggregationId}/tokens`, {
      method: 'POST',
      body: { name: `空白范围聚合 Token ${suffix}`, toolScope: ['', ' '] },
    }),
    422,
    'validation_failed',
    '聚合空白范围',
  );
  assert.ok(
    aggregationBody.error.fieldErrors.some((item: Item) => item.path.startsWith('body.toolScope')),
    '聚合空白范围字段定位',
  );
  const aggregationAfter = Number(
    requireInstance().query.get(
      'SELECT COUNT(*) AS n FROM mcp_tokens WHERE endpoint_type = ? AND endpoint_id = ?',
      ['aggregation', aggregationId],
    ).n,
  );
  assert.equal(aggregationAfter, 0, '聚合空白范围不得创建 Token');
});
