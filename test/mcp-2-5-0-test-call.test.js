import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';

import { startSyntheticInstance } from './helpers/p2cd-instance.js';

/*
 * 历史版本 2.5.0 工具试调用路由与执行边界。
 *
 * 使用临时实例（随机端口、临时 DATA_DIR、随机管理员密码）与 127.0.0.1
 * 上游 mock，只验证会话鉴权、工具校验、确认、超时、截断与审计脱敏。
 */

const suffix = crypto.randomBytes(3).toString('hex');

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

let instance = null;
let mock = null;
let origin = '';
let resourceId = 0;
let tokenId = 0;

function sendJson(res, payload, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

async function readBody(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body;
}

function createMockHandler(calls) {
  return async (req, res) => {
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

async function startMock() {
  const calls = [];
  const server = http.createServer(createMockHandler(calls));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    calls,
    url: `http://127.0.0.1:${port}/mcp`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function expectJson(result, status, label) {
  assert.equal(result.status, status, `${label} status`);
  assert.match(result.headers['content-type'] || '', /^application\/json/, label);
  return result.body;
}

function expectCode(result, status, code, label) {
  const body = expectJson(result, status, label);
  assert.equal(body?.error?.code, code, label);
  return body;
}

function call(pathname, options = {}) {
  return instance.request(pathname, options);
}

async function expectInvalidParams(body, label) {
  expectCode(
    await call(`/api/mcp/servers/${resourceId}/test-call`, {
      method: 'POST',
      body,
    }),
    400,
    'invalid_params',
    label,
  );
}

async function expectTimeoutInvalid(timeoutMs, label) {
  const body = expectCode(
    await call(`/api/mcp/servers/${resourceId}/test-call`, {
      method: 'POST',
      body: { tool: 'echo', arguments: {}, timeoutMs },
    }),
    400,
    'invalid_params',
    label,
  );
  assert.equal(body.error.field, 'timeoutMs', `${label} field`);
  return body;
}

function latestAudit() {
  const row = instance.query.get(
    "SELECT action, target_type, target_id, target_name, detail FROM audit_logs WHERE action = 'mcp.test_call' ORDER BY id DESC LIMIT 1",
  );
  if (!row) return null;
  let detail;
  try {
    detail = JSON.parse(row.detail);
  } catch {
    detail = {};
  }
  return { ...row, detail };
}

function auditCount() {
  return Number(
    instance.query.get("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'mcp.test_call'").n,
  );
}

function expectDeniedAudit({ errorCode, tool = '', argumentKeys }, label = 'denied') {
  const audit = latestAudit();
  assert.ok(audit, `${label} 审计`);
  assert.equal(audit.detail.status, 'denied', label);
  assert.equal(audit.detail.errorCode, errorCode, label);
  assert.equal(audit.detail.tool, tool, label);
  assert.equal(audit.detail.truncated, false, label);
  if (argumentKeys !== undefined) assert.deepEqual(audit.detail.argumentKeys, argumentKeys, label);
  return audit;
}

test.before(async () => {
  mock = await startMock();
  origin = mock.url.replace(/\/mcp$/, '');
  instance = await startSyntheticInstance({
    env: { SUBDECK_SYNTHETIC_ALLOW_ORIGIN: origin },
  });
  await instance.login();
  const created = await call('/api/mcp/servers', {
    method: 'POST',
    body: {
      name: `试调用资源 ${suffix}`,
      slug: `tc-${suffix}`,
      transport: 'http',
      url: mock.url,
      allowPrivate: true,
      directEnabled: true,
      timeout: 2,
    },
  });
  const createdBody = expectJson(created, 201, '创建资源');
  resourceId = createdBody.server.id;
  expectJson(
    await call(`/api/mcp/servers/${resourceId}/check`, { method: 'POST' }),
    200,
    '检查资源',
  );
  expectJson(
    await call(`/api/mcp/servers/${resourceId}/tools`, {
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
  const token = await call(`/api/mcp/servers/${resourceId}/tokens`, {
    method: 'POST',
    body: { name: `试调用 Token ${suffix}` },
  });
  tokenId = expectJson(token, 201, '创建 Token').item.id;
});

test.after(async () => {
  if (instance) await instance.dispose();
  if (mock) await mock.close();
});

test('试调用会话鉴权：未登录或仅 Bearer 均 401', async () => {
  const unauth = await call(`/api/mcp/servers/${resourceId}/test-call`, {
    method: 'POST',
    body: { tool: 'echo', arguments: {} },
    auth: false,
  });
  assert.equal(unauth.status, 401);
  const bearer = await call(`/api/mcp/servers/${resourceId}/test-call`, {
    method: 'POST',
    body: { tool: 'echo', arguments: {} },
    auth: false,
    headers: { authorization: 'Bearer fake-token' },
  });
  assert.equal(bearer.status, 401);
});

test('试调用端点范围：id=0 明确不支持，未知 id 404', async () => {
  expectCode(
    await call('/api/mcp/servers/0/test-call', {
      method: 'POST',
      body: { tool: 'echo', arguments: {} },
    }),
    400,
    'builtin_not_supported',
    '内置端点',
  );
  expectCode(
    await call('/api/mcp/servers/999999/test-call', {
      method: 'POST',
      body: { tool: 'echo', arguments: {} },
    }),
    404,
    'not_found',
    '未知资源',
  );
});

test('试调用参数边界：非法 JSON / 数组 / null / 超限请求体', async () => {
  expectJson(
    await call(`/api/mcp/servers/${resourceId}/test-call`, {
      method: 'POST',
      rawBody: '{bad',
      headers: { 'content-type': 'application/json' },
    }),
    400,
    '非法 JSON',
  );
  await expectInvalidParams({ tool: 'echo', arguments: [] }, '数组参数');
  await expectInvalidParams({ tool: 'echo', arguments: null }, 'null 参数');
  const huge = JSON.stringify({ tool: 'echo', arguments: { text: 'x'.repeat(300 * 1024) } });
  assert.equal(
    (
      await call(`/api/mcp/servers/${resourceId}/test-call`, {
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
  await expectTimeoutInvalid('500', '数值字符串超时');
  await expectTimeoutInvalid('', '空字符串超时');
  await expectTimeoutInvalid(true, '布尔超时');
  await expectTimeoutInvalid({}, '对象超时');
  await expectTimeoutInvalid([], '数组超时');
  await expectInvalidParams({ arguments: {} }, '缺少工具名');
});

test('timeoutMs 整数越界被夹到 1000–300000，不返回 400', async () => {
  const beforeCalls = mock.calls.length;
  for (const [label, timeoutMs] of [
    ['下界 0', 0],
    ['负整数', -100],
    ['上界 300001', 300001],
    ['null 走默认', null],
  ]) {
    const result = expectJson(
      await call(`/api/mcp/servers/${resourceId}/test-call`, {
        method: 'POST',
        body: { tool: 'echo', arguments: {}, timeoutMs },
      }),
      200,
      label,
    );
    assert.equal(result.ok, true, label);
  }
  assert.equal(mock.calls.length, beforeCalls + 4, '夹取/默认后仍应发起上游调用');
});

test('试调用工具校验：未知 / 未启用不发起上游调用', async () => {
  const beforeCalls = mock.calls.length;
  expectCode(
    await call(`/api/mcp/servers/${resourceId}/test-call`, {
      method: 'POST',
      body: { tool: 'missing', arguments: {}, confirm: true },
    }),
    400,
    'tool_not_found',
    '未知工具',
  );
  expectCode(
    await call(`/api/mcp/servers/${resourceId}/test-call`, {
      method: 'POST',
      body: { tool: 'slow', arguments: {}, confirm: true },
    }),
    400,
    'tool_disabled',
    '未启用工具',
  );
  assert.equal(mock.calls.length, beforeCalls, '校验失败不得调用上游');
});

test('未被有效资源定位的请求不写试调用审计：401 / 内置 id=0 / 未知 id', async () => {
  const before = auditCount();
  assert.equal(
    (
      await call(`/api/mcp/servers/${resourceId}/test-call`, {
        method: 'POST',
        body: { tool: 'echo', arguments: { text: 'no-audit' } },
        auth: false,
      })
    ).status,
    401,
    '未登录',
  );
  expectCode(
    await call('/api/mcp/servers/0/test-call', {
      method: 'POST',
      body: { tool: 'echo', arguments: {} },
    }),
    400,
    'builtin_not_supported',
    '内置端点',
  );
  expectCode(
    await call('/api/mcp/servers/999999/test-call', {
      method: 'POST',
      body: { tool: 'echo', arguments: {} },
    }),
    404,
    'not_found',
    '未知资源',
  );
  assert.equal(auditCount(), before, '401/内置/未知服务器不得写 mcp.test_call');
});

test('参数解析被拒写 denied 审计：非法 JSON / 413 / 参数形状', async () => {
  const invalid = await call(`/api/mcp/servers/${resourceId}/test-call`, {
    method: 'POST',
    rawBody: '{bad',
    headers: { 'content-type': 'application/json' },
  });
  assert.equal(invalid.status, 400, '非法 JSON');
  const audit = expectDeniedAudit({ errorCode: 'invalid_json', argumentKeys: [] }, '非法 JSON');
  assert.equal(audit.action, 'mcp.test_call');
  assert.equal(audit.target_type, 'mcp');
  assert.equal(Number(audit.target_id), resourceId);
  assert.equal(audit.detail.serverId, resourceId);
  assert.equal(typeof audit.detail.durationMs, 'number');
  assert.equal(JSON.stringify(audit.detail).includes('{bad'), false);

  const huge = JSON.stringify({ tool: 'echo', arguments: { text: 'x'.repeat(300 * 1024) } });
  const tooLarge = await call(`/api/mcp/servers/${resourceId}/test-call`, {
    method: 'POST',
    rawBody: huge,
    headers: { 'content-type': 'application/json' },
  });
  assert.equal(tooLarge.status, 413, '请求体超过 256KB');
  const largeAudit = expectDeniedAudit({ errorCode: 'payload_too_large', argumentKeys: [] }, '413');
  assert.equal(largeAudit.detail.serverId, resourceId);

  for (const [label, args] of [
    ['数组参数', []],
    ['null 参数', null],
  ]) {
    await expectInvalidParams({ tool: 'echo', arguments: args }, label);
    expectDeniedAudit({ errorCode: 'invalid_params', tool: 'echo', argumentKeys: [] }, label);
  }

  await expectInvalidParams({ arguments: {} }, '缺少工具名');
  expectDeniedAudit({ errorCode: 'invalid_params', argumentKeys: [] }, '缺少工具名');
});

test('超时/工具/确认校验被拒写 denied 审计，且参数值不泄漏', async () => {
  const beforeCalls = mock.calls.length;
  const secret = 'should-not-leak';
  for (const [label, timeoutMs] of [
    ['字符串', 'soon'],
    ['布尔', true],
    ['对象', {}],
    ['数组', []],
    ['小数', 1.5],
  ]) {
    const body = expectCode(
      await call(`/api/mcp/servers/${resourceId}/test-call`, {
        method: 'POST',
        body: { tool: 'echo', arguments: { secret, note: 'visible-key' }, timeoutMs },
      }),
      400,
      'invalid_params',
      `非法超时（${label}）+ 敏感参数`,
    );
    assert.equal(body.error.field, 'timeoutMs', label);
    const denied = expectDeniedAudit(
      { errorCode: 'invalid_params', tool: 'echo' },
      `非法超时（${label}）`,
    );
    assert.ok(denied.detail.argumentKeys.includes('secret'), label);
    assert.ok(denied.detail.argumentKeys.includes('note'), label);
    assert.equal(JSON.stringify(denied.detail).includes(secret), false, label);
    assert.equal(JSON.stringify(denied.detail).includes('visible-key'), false, label);
  }

  const longKey = 'k'.repeat(70);
  const manyArgs = { [longKey]: 'v' };
  for (let index = 0; index < 15; index += 1) manyArgs[`key${index}`] = 'v';
  await expectInvalidParams({ tool: 'echo', arguments: manyArgs, timeoutMs: true }, '参数键名上限');
  const audit = latestAudit();
  assert.equal(audit.detail.argumentKeys.length, 12, '最多记录 12 个参数键');
  assert.equal(audit.detail.argumentKeys[0].length, 64, '键名截断到 64 字符');
  assert.ok(
    audit.detail.argumentKeys.every((key) => key.length <= 64),
    '每个键名不超过 64 字符',
  );

  for (const [label, payload, errorCode, tool] of [
    ['未知工具', { tool: 'missing', arguments: {}, confirm: true }, 'tool_not_found', 'missing'],
    ['未启用工具', { tool: 'slow', arguments: {}, confirm: true }, 'tool_disabled', 'slow'],
    ['未确认写工具', { tool: 'sum', arguments: { a: 1, b: 2 } }, 'confirmation_required', 'sum'],
  ]) {
    expectCode(
      await call(`/api/mcp/servers/${resourceId}/test-call`, { method: 'POST', body: payload }),
      400,
      errorCode,
      label,
    );
    expectDeniedAudit({ errorCode, tool }, label);
  }
  assert.deepEqual(latestAudit().detail.argumentKeys, ['a', 'b'], '确认拒绝仍记录键名');
  assert.equal(mock.calls.length, beforeCalls, '所有被拒请求不得调用上游');
});

test('成功试调用仍写 ok 审计，不被 denied 逻辑覆盖', async () => {
  const ok = expectJson(
    await call(`/api/mcp/servers/${resourceId}/test-call`, {
      method: 'POST',
      body: { tool: 'echo', arguments: { text: 'audit-ok' } },
    }),
    200,
    '成功试调用',
  );
  assert.equal(ok.ok, true);
  let audit = latestAudit();
  assert.equal(audit.detail.status, 'ok');
  assert.equal(audit.detail.errorCode, '');
  assert.equal(audit.detail.truncated, false);
  assert.deepEqual(audit.detail.argumentKeys, ['text']);

  expectCode(
    await call(`/api/mcp/servers/${resourceId}/test-call`, {
      method: 'POST',
      body: { tool: 'missing', arguments: {} },
    }),
    400,
    'tool_not_found',
    '被拒后',
  );
  audit = latestAudit();
  assert.equal(audit.detail.status, 'denied');

  assert.equal(
    (
      await call(`/api/mcp/servers/${resourceId}/test-call`, {
        method: 'POST',
        body: { tool: 'echo', arguments: {} },
      })
    ).status,
    200,
    '再次成功',
  );
  audit = latestAudit();
  assert.equal(audit.detail.status, 'ok');
  assert.deepEqual(audit.detail.argumentKeys, []);
});

test('非只读工具必须 confirm，确认后成功；只读工具免确认', async () => {
  const beforeCalls = mock.calls.length;
  expectCode(
    await call(`/api/mcp/servers/${resourceId}/test-call`, {
      method: 'POST',
      body: { tool: 'sum', arguments: { a: 1, b: 2 } },
    }),
    400,
    'confirmation_required',
    '写工具未确认',
  );
  assert.equal(mock.calls.length, beforeCalls, '未确认不得调用上游');

  const confirmed = expectJson(
    await call(`/api/mcp/servers/${resourceId}/test-call`, {
      method: 'POST',
      body: { tool: 'sum', arguments: { a: 1, b: 2 }, confirm: true },
    }),
    200,
    '写工具确认后调用',
  );
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.tool.name, 'sum');
  assert.equal(typeof confirmed.durationMs, 'number');
  assert.equal(confirmed.truncated, false);

  const readonly = expectJson(
    await call(`/api/mcp/servers/${resourceId}/test-call`, {
      method: 'POST',
      body: { tool: 'echo', arguments: { text: 'hello-secret-value' } },
    }),
    200,
    '只读工具免确认',
  );
  assert.equal(readonly.ok, true);
  assert.equal(readonly.tool.name, 'echo');

  const audit = latestAudit();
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
  assert.equal(JSON.stringify(audit.detail).includes(mock.url), false);
});

test('试调用超时返回 200 结果码并审计 timeout', async () => {
  expectJson(
    await call(`/api/mcp/servers/${resourceId}/tools`, {
      method: 'PUT',
      body: { tools: { slow: true } },
    }),
    200,
    '启用慢工具',
  );
  for (const timeoutMs of [1, 0, -100]) {
    const result = expectJson(
      await call(`/api/mcp/servers/${resourceId}/test-call`, {
        method: 'POST',
        body: { tool: 'slow', arguments: {}, timeoutMs },
      }),
      200,
      `超时试调用 timeoutMs=${timeoutMs}`,
    );
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, 'timeout');
    assert.ok(result.durationMs >= 900, `timeoutMs=${timeoutMs} 应夹到 1000ms 后触发超时`);
  }
  const audit = latestAudit();
  assert.equal(audit.detail.status, 'timeout');
  assert.equal(audit.detail.errorCode, 'timeout');
});

test('结果默认截断到 20,000 字符，审计只记 truncated', async () => {
  expectJson(
    await call(`/api/mcp/servers/${resourceId}/tools`, {
      method: 'PUT',
      body: { tools: { big: true } },
    }),
    200,
    '启用大结果工具',
  );
  const result = expectJson(
    await call(`/api/mcp/servers/${resourceId}/test-call`, {
      method: 'POST',
      body: { tool: 'big', arguments: {} },
    }),
    200,
    '截断试调用',
  );
  assert.equal(result.ok, true);
  assert.equal(result.truncated, true);
  assert.ok(result.resultChars >= 70 * 1024);
  assert.equal(String(result.result).length, 20_000);
  assert.match(result.notice, /20000 字符/);
  const audit = latestAudit();
  assert.equal(audit.detail.truncated, true);
  assert.equal(JSON.stringify(audit.detail).includes('xxxxxxxxxx'), false);
});

test('fetch_url / fetch_raw 截断上限为 64,000 字符', async () => {
  expectJson(
    await call(`/api/mcp/servers/${resourceId}/tools`, {
      method: 'PUT',
      body: { tools: { fetch_url: true, fetch_raw: true } },
    }),
    200,
    '启用抓取工具',
  );
  const medium = expectJson(
    await call(`/api/mcp/servers/${resourceId}/test-call`, {
      method: 'POST',
      body: { tool: 'fetch_url', arguments: { size: 30_000 } },
    }),
    200,
    'fetch_url 30K 不截断',
  );
  assert.equal(medium.truncated, false);
  assert.ok(medium.resultChars >= 30_000, '30K 内容超过默认 20K 上限但未触发截断');
  assert.ok(medium.resultChars < 64_000);
  const mediumText = JSON.stringify(medium.result);
  assert.equal(mediumText.includes('u'.repeat(30_000)), true);
  assert.equal(mediumText.length, medium.resultChars);

  const urlCapped = expectJson(
    await call(`/api/mcp/servers/${resourceId}/test-call`, {
      method: 'POST',
      body: { tool: 'fetch_url', arguments: {} },
    }),
    200,
    'fetch_url 70K 截断',
  );
  assert.equal(urlCapped.truncated, true);
  assert.equal(String(urlCapped.result).length, 64_000);
  assert.match(urlCapped.notice, /64000 字符/);

  const rawCapped = expectJson(
    await call(`/api/mcp/servers/${resourceId}/test-call`, {
      method: 'POST',
      body: { tool: 'fetch_raw', arguments: {} },
    }),
    200,
    'fetch_raw 70K 截断',
  );
  assert.equal(rawCapped.truncated, true);
  assert.equal(String(rawCapped.result).length, 64_000);
});

test('服务器停用不阻断试调用，且试调用不更新 Token 使用时间', async () => {
  expectJson(
    await call(`/api/mcp/servers/${resourceId}`, { method: 'PUT', body: { enabled: false } }),
    200,
    '停用资源',
  );
  const result = expectJson(
    await call(`/api/mcp/servers/${resourceId}/test-call`, {
      method: 'POST',
      body: { tool: 'echo', arguments: {} },
    }),
    200,
    '停用后试调用',
  );
  assert.equal(result.ok, true);
  const token = instance.query.get('SELECT last_used_at FROM mcp_tokens WHERE id = ?', [tokenId]);
  assert.equal(token.last_used_at, null);
});

test('外部 Token 工具范围：未启用/未知工具 400，Token 不创建', async () => {
  const before = Number(
    instance.query.get('SELECT COUNT(*) AS n FROM mcp_tokens WHERE endpoint_id = ?', [resourceId])
      .n,
  );
  const disabled = expectCode(
    await call(`/api/mcp/servers/${resourceId}/tokens`, {
      method: 'POST',
      body: { name: `禁用范围 ${suffix}`, toolScope: ['disabled'] },
    }),
    400,
    'tool_disabled',
    '未启用工具范围',
  );
  assert.equal(disabled.error.field, 'toolScope');
  const unknown = expectCode(
    await call(`/api/mcp/servers/${resourceId}/tokens`, {
      method: 'POST',
      body: { name: `未知范围 ${suffix}`, toolScope: ['missing'] },
    }),
    400,
    'unknown_tool',
    '未知工具范围',
  );
  assert.equal(unknown.error.field, 'toolScope');
  const after = Number(
    instance.query.get('SELECT COUNT(*) AS n FROM mcp_tokens WHERE endpoint_id = ?', [resourceId])
      .n,
  );
  assert.equal(after, before, '校验失败不得创建 Token');
});

test('空白 toolScope 400 invalid_tool_scope：资源与聚合均不创建 Token', async () => {
  const resourceBefore = Number(
    instance.query.get(
      'SELECT COUNT(*) AS n FROM mcp_tokens WHERE endpoint_type = ? AND endpoint_id = ?',
      ['resource', resourceId],
    ).n,
  );
  const resourceBody = expectCode(
    await call(`/api/mcp/servers/${resourceId}/tokens`, {
      method: 'POST',
      body: { name: `空白范围资源 ${suffix}`, toolScope: [' ', ''] },
    }),
    400,
    'invalid_tool_scope',
    '资源空白范围',
  );
  assert.equal(resourceBody.error.field, 'toolScope');
  const resourceAfter = Number(
    instance.query.get(
      'SELECT COUNT(*) AS n FROM mcp_tokens WHERE endpoint_type = ? AND endpoint_id = ?',
      ['resource', resourceId],
    ).n,
  );
  assert.equal(resourceAfter, resourceBefore, '资源空白范围不得创建 Token');

  const created = expectJson(
    await call('/api/mcp/aggregations', {
      method: 'POST',
      body: { name: `空白范围聚合 ${suffix}`, slug: `blank-agg-${suffix}` },
    }),
    201,
    '创建聚合',
  );
  const aggregationId = created.aggregation.id;
  const aggregationBody = expectCode(
    await call(`/api/mcp/aggregations/${aggregationId}/tokens`, {
      method: 'POST',
      body: { name: `空白范围聚合 Token ${suffix}`, toolScope: [' '] },
    }),
    400,
    'invalid_tool_scope',
    '聚合空白范围',
  );
  assert.equal(aggregationBody.error.field, 'toolScope');
  const aggregationAfter = Number(
    instance.query.get(
      'SELECT COUNT(*) AS n FROM mcp_tokens WHERE endpoint_type = ? AND endpoint_id = ?',
      ['aggregation', aggregationId],
    ).n,
  );
  assert.equal(aggregationAfter, 0, '聚合空白范围不得创建 Token');
});
