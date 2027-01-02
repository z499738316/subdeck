import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { generateSecretKey } from '../src/platform/crypto.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-pricing-api-test-'));
// 3.0 空库不生成 secret.key；写 API Key/密文需要配对 key（见 schema-3.0 §9）。
generateSecretKey(path.join(dataDir, 'secret.key'));
const USERNAME = 'pricingtest';
const PASSWORD = 'pricing-test-password-123';
const TOKEN = 'pricing-api-gateway-token';

let child: ChildProcess | null = null;
let base = '';
let cookie = '';
let serverLog = '';
let mock: http.Server | null = null;
let mockPort = 0;
let resourceId = 0;
let expressionResourceId = 0;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(timeoutMs = 30_000) {
  const running = child;
  assert.ok(running);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (running.exitCode !== null) {
      throw new Error(`临时服务提前退出（${running.exitCode}）：\n${serverLog}`);
    }
    try {
      const response = await fetch(`${base}/api/v1/auth/me`);
      if (response.ok) return;
    } catch {
      /* 服务尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

async function startServer() {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  serverLog = '';
  child = spawn(process.execPath, ['--no-warnings', 'dist/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      ADMIN_PASSWORD: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  assert.ok(child.stdout);
  assert.ok(child.stderr);
  child.stdout.on('data', (chunk) => {
    serverLog += chunk;
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk;
  });
  await waitForServer();
}

async function stopServer() {
  if (!child) return;
  const current = child;
  child = null;
  current.kill('SIGTERM');
  await new Promise((resolve) => current.once('exit', resolve));
}

async function api(
  pathname: string,
  {
    method = 'GET',
    body,
    auth = true,
    headers: extraHeaders = {},
  }: {
    method?: string;
    body?: unknown;
    auth?: boolean;
    headers?: Record<string, string>;
  } = {},
) {
  const headers: Record<string, string> = { ...extraHeaders };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (auth && cookie) headers.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { response, data, text };
}

async function gateway(pathname: string) {
  const response = await fetch(`${base}/ai/pricing-api${pathname}`, {
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  const text = await response.text();
  return { response, text };
}

/** 3.0 资源更新是整单 PUT + If-Match：先取当前 ETag 与必填 name。 */
async function updateResource(id: number, body: Record<string, unknown>) {
  const current = await api(`/api/v1/resources/${id}`);
  assert.equal(current.response.status, 200, current.text);
  const etag = current.response.headers.get('etag');
  assert.ok(etag);
  const headers = { 'if-match': etag };
  return api(`/api/v1/resources/${id}`, {
    method: 'PUT',
    headers,
    body: { name: current.data.data.name, ...body },
  });
}

const BILLING_KEYS = new Set([
  'pricing',
  'pricingConfigured',
  'estimatedCost',
  'inputPrice',
  'outputPrice',
  'cacheWritePrice',
  'cacheReadPrice',
  'requestPrice',
  'request',
  'multiplier',
  'ai_price_input',
  'ai_price_output',
  'ai_price_cache_write',
  'ai_price_cache_read',
  'ai_price_request',
  'ai_multiplier',
  'ai_pricing_configured',
  'configured',
  'expression',
  'billingExpression',
  'billingMode',
  'ai_billing_mode',
  'ai_billing_expression',
]);

function assertNoBillingFields(value: unknown, at = '$') {
  if (value === null || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    assert.ok(!BILLING_KEYS.has(key), `${at}.${key} 不应出现在公开响应中`);
    assertNoBillingFields(item, `${at}.${key}`);
  }
}

test.before(async () => {
  await startPricingApiMock();
  await seedPricingApiResource();
  await seedPricingApiAggregate();
});

async function startPricingApiMock() {
  const mockServer = http.createServer((req, res) => {
    // 请求体内容不用，但要读完才会触发 end。
    req.on('data', () => {});
    req.on('end', () => {
      const text = JSON.stringify({
        id: 'mock-completion',
        object: 'chat.completion',
        model: 'api-mock-model',
        choices: [
          { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      });
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(text),
      });
      res.end(text);
    });
  });
  mock = mockServer;
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  mockPort = (mockServer.address() as { port: number }).port;
}

async function seedPricingApiResource() {
  await startServer();
  const setup = await api('/api/v1/auth/setup', {
    method: 'POST',
    auth: false,
    body: { username: USERNAME, password: PASSWORD },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');

  const created = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'API 计费模型',
      slug: 'pricing-api-model',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'openai',
        endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'api-mock-model',
        auth: 'none',
        pricing: {
          mode: 'usage',
          configured: true,
          input: 1,
          output: 2,
          cacheWrite: 0.5,
          cacheRead: 0.1,
          request: 0.75,
          multiplier: 2,
        },
      },
    },
  });
  assert.equal(created.response.status, 201, created.text);
  resourceId = created.data.data.resource.id;
  assert.deepEqual(created.data.data.resource.ai.pricing, {
    mode: 'usage',
    expression: '',
    input: 1,
    output: 2,
    cacheWrite: 0.5,
    cacheRead: 0.1,
    request: 0.75,
    multiplier: 2,
    configured: true,
  });
}

async function seedPricingApiAggregate() {
  const aggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: 'API 计费聚合',
      slug: 'pricing-api',
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: {
        mode: 'primary_backup',
        targets: [
          {
            resourceId,
            model: 'api-mock-model',
            type: 'chat',
            mapping: 'api-mock-model',
            priority: 10,
            weight: 10,
          },
        ],
      },
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);
}

test.after(async () => {
  await stopServer();
  const mockServer = mock;
  if (mockServer) {
    await new Promise((resolve) => mockServer.close(resolve));
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('管理员接口返回计费字段，列表接口不丢失', async () => {
  const listed = await api('/api/v1/resources');
  assert.equal(listed.response.status, 200, listed.text);
  const item = listed.data.data.find(
    (row: { id: number; ai: { pricing: Record<string, unknown> } }) => row.id === resourceId,
  );
  assert.ok(item);
  assert.deepEqual(item.ai.pricing, {
    mode: 'usage',
    expression: '',
    input: 1,
    output: 2,
    cacheWrite: 0.5,
    cacheRead: 0.1,
    request: 0.75,
    multiplier: 2,
    configured: true,
  });
});

test('服务端拒绝非法计费输入，错误可读', async () => {
  const invalid = await updateResource(resourceId, {
    ai: { pricing: { input: 1.1234567 } },
  });
  assert.equal(invalid.response.status, 422, invalid.text);
  assert.equal(invalid.data.error.code, 'validation_failed');
  assert.ok(
    invalid.data.error.fieldErrors.some((item: { message: string }) =>
      item.message.includes('最多 6 位小数'),
    ),
    invalid.text,
  );

  const after = await api(`/api/v1/resources/${resourceId}`);
  assert.deepEqual(
    after.data.data.ai.pricing,
    {
      mode: 'usage',
      expression: '',
      input: 1,
      output: 2,
      cacheWrite: 0.5,
      cacheRead: 0.1,
      request: 0.75,
      multiplier: 2,
      configured: true,
    },
    '非法保存不能改动已保存计费',
  );
});

test('请求价格未提交保留与显式 0 覆盖', async () => {
  const update = (ai: Record<string, unknown>) => updateResource(resourceId, { ai });

  // 主入参：嵌套 ai.pricing.request。
  let saved = await update({ pricing: { request: 0.25 } });
  assert.equal(saved.response.status, 200, saved.text);
  assert.equal(saved.data.data.resource.ai.pricing.request, 0.25);

  // 只改其他计费字段时，未提交的请求价格保留旧值。
  saved = await update({ pricing: { input: 1 } });
  assert.equal(saved.response.status, 200, saved.text);
  assert.equal(saved.data.data.resource.ai.pricing.request, 0.25);

  // 显式 0 允许把请求费清零。
  saved = await update({ pricing: { request: 0 } });
  assert.equal(saved.response.status, 200, saved.text);
  assert.equal(saved.data.data.resource.ai.pricing.request, 0);

  // 恢复 0.75，供后面的重启持久化断言使用。
  saved = await update({ pricing: { request: 0.75 } });
  assert.equal(saved.response.status, 200, saved.text);

  // 非法类型由契约 422 拒绝，且不改动已保存值。
  const invalid = await update({ pricing: { request: '1e3' } });
  assert.equal(invalid.response.status, 422, invalid.text);
  assert.equal(invalid.data.error.code, 'validation_failed');
  const after = await api(`/api/v1/resources/${resourceId}`);
  assert.equal(after.response.status, 200, after.text);
  assert.equal(after.data.data.ai.pricing.request, 0.75);
});

const EXPRESSION = [
  'weekday >= 1 && weekday <= 5 && !holiday',
  '&& ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18))',
  '? tier("peak", p * 2 + c * 8 + cr * 0.04)',
  ': tier("offpeak", p * 1 + c * 4 + cr * 0.02)',
].join(' ');

test('计费方式与表达式保存、读取、未提交保留与非法输入 400', async () => {
  await createExpressionPricingResource();
  await assertExpressionPricingUpdates();
  await assertExpressionPricingErrors();
  await assertExpressionPricingInjection();
});

async function createExpressionPricingResource() {
  const created = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: '表达式计费模型',
      slug: 'pricing-expression-model',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'openai',
        endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'api-mock-model',
        auth: 'none',
        pricing: {
          mode: 'expression',
          expression: EXPRESSION,
          configured: true,
          input: 1,
          output: 2,
          cacheWrite: 0.5,
          cacheRead: 0.1,
          request: 0.75,
          multiplier: 2,
        },
      },
    },
  });
  assert.equal(created.response.status, 201, created.text);
  assert.ok(
    !(created.data.data.warnings || []).some((message: string) =>
      message.includes('2028 年节假日数据缺失'),
    ),
    '保存校验内部使用的 2028 样例向量不应进入保存响应的 warnings',
  );
  expressionResourceId = created.data.data.resource.id;
  assert.deepEqual(created.data.data.resource.ai.pricing, {
    mode: 'expression',
    expression: EXPRESSION,
    input: 1,
    output: 2,
    cacheWrite: 0.5,
    cacheRead: 0.1,
    request: 0.75,
    multiplier: 2,
    configured: true,
  });

  const read = await api(`/api/v1/resources/${expressionResourceId}`);
  assert.equal(read.response.status, 200, read.text);
  assert.equal(read.data.data.ai.pricing.mode, 'expression');
  assert.equal(read.data.data.ai.pricing.expression, EXPRESSION);
}

async function assertExpressionPricingUpdates() {
  // 未提交 mode / expression 时保留；只提交价格也不丢失。
  let saved = await updateResource(expressionResourceId, {
    ai: { pricing: { input: 1.5 } },
  });
  assert.equal(saved.response.status, 200, saved.text);
  assert.equal(saved.data.data.resource.ai.pricing.mode, 'expression');
  assert.equal(saved.data.data.resource.ai.pricing.expression, EXPRESSION);
  assert.ok(
    !(saved.data.data.warnings || []).some((message: string) =>
      message.includes('2028 年节假日数据缺失'),
    ),
    '更新表达式模型不应返回内部样例的 2028 缺失 warning',
  );

  // 切到按次时表达式仍保留，只是不再参与计算；再切回表达式无需重填。
  saved = await updateResource(expressionResourceId, {
    ai: { pricing: { mode: 'per_request', request: 0.9 } },
  });
  assert.equal(saved.response.status, 200, saved.text);
  assert.equal(saved.data.data.resource.ai.pricing.mode, 'per_request');
  assert.equal(saved.data.data.resource.ai.pricing.expression, EXPRESSION);
  assert.equal(saved.data.data.resource.ai.pricing.request, 0.9);

  saved = await updateResource(expressionResourceId, {
    ai: { pricing: { mode: 'expression' } },
  });
  assert.equal(saved.response.status, 200, saved.text);
  assert.equal(saved.data.data.resource.ai.pricing.mode, 'expression');
}

async function assertExpressionPricingErrors() {
  // 非法 mode：字段可定位，且不改动已保存值。
  const badMode = await updateResource(expressionResourceId, {
    ai: { pricing: { mode: 'token' } },
  });
  assert.equal(badMode.response.status, 422, badMode.text);
  assert.equal(badMode.data.error.code, 'validation_failed');
  let after = await api(`/api/v1/resources/${expressionResourceId}`);
  assert.equal(after.data.data.ai.pricing.mode, 'expression');
  assert.equal(after.data.data.ai.pricing.expression, EXPRESSION);

  // 非法表达式：422 + 字段定位，旧值不变。
  const badExpression = await updateResource(expressionResourceId, {
    ai: { pricing: { expression: 'foo + 1' } },
  });
  assert.equal(badExpression.response.status, 422, badExpression.text);
  const badDetail = badExpression.data.error.fieldErrors.find(
    (item: { path: string; message: string }) => item.path.endsWith('ai.pricing.expression'),
  );
  assert.ok(badDetail, badExpression.text);
  assert.match(badDetail.message, /未知变量/);
  after = await api(`/api/v1/resources/${expressionResourceId}`);
  assert.equal(after.data.data.ai.pricing.expression, EXPRESSION);
}

async function assertExpressionPricingInjection() {
  // 表达式模式下启用计费却填空表达式：拒绝。
  const emptyExpression = await updateResource(expressionResourceId, {
    ai: { pricing: { mode: 'expression', expression: '   ' } },
  });
  assert.equal(emptyExpression.response.status, 422, emptyExpression.text);
  assert.ok(
    emptyExpression.data.error.fieldErrors.some((item: { message: string }) =>
      item.message.includes('必须填写表达式'),
    ),
    emptyExpression.text,
  );

  // 超过 2,000 个字符被拒绝。
  const tooLong = await updateResource(expressionResourceId, {
    ai: { pricing: { expression: `fixed(0.01)${' '.repeat(1988)}+1` } },
  });
  assert.equal(tooLong.response.status, 422, tooLong.text);
  assert.ok(
    tooLong.data.error.fieldErrors.some((item: { message: string }) =>
      /2,000 个字符/.test(item.message),
    ),
    tooLong.text,
  );

  // 注入和属性访问同样在保存入口被拒绝。
  for (const expression of ['eval("1")', 'p.constructor', 'process.env', 'tier("a" + "b", 1)']) {
    const rejected = await updateResource(expressionResourceId, {
      ai: { pricing: { expression } },
    });
    assert.equal(rejected.response.status, 422, `${expression}: ${rejected.text}`);
  }

  // 收尾：恢复表达式与按次价格，供重启持久化断言。
  const saved = await updateResource(expressionResourceId, {
    ai: {
      pricing: {
        mode: 'expression',
        expression: EXPRESSION,
        input: 1,
        request: 0.75,
      },
    },
  });
  assert.equal(saved.response.status, 200, saved.text);
}

test('表达式试算接口：成功、错误定位、不落库', async () => {
  const beforeCount = await assertPricingPreviewSuccess();
  await assertPricingPreviewWarningsAndProtocols();
  await assertPricingPreviewInvalid(beforeCount);
});

async function assertPricingPreviewSuccess() {
  const before = await api('/api/v1/resources');
  const beforeCount = before.data.data.length;

  const preview = await api('/api/v1/ai/pricing/preview', {
    method: 'POST',
    body: {
      expression: EXPRESSION,
      usage: { input: 1000, output: 500, cacheRead: 200, cacheWrite: 0, protocol: 'anthropic' },
      time: '2026-01-05 09:00',
    },
  });
  assert.equal(preview.response.status, 200, preview.text);
  assert.equal(preview.data.data.cost, 0.006008);
  assert.equal(preview.data.data.tier, 'peak');
  assert.equal(preview.data.data.holiday, false);
  assert.equal(preview.data.data.workday, true);
  assert.equal(preview.data.data.time, '2026-01-05 09:00');
  assert.deepEqual(preview.data.data.variables, {
    p: 0.001,
    c: 0.0005,
    cr: 0.0002,
    cc: 0,
    len: 1200,
    hour: 9,
    minute: 0,
    weekday: 1,
    month: 1,
    day: 5,
    date: 20260105,
  });
  assert.deepEqual(
    preview.data.data.warnings,
    [],
    '2026 试算不应带出保存校验内部样例的 2028 缺失年份 warning',
  );
  assert.equal(preview.data.data.usage.billableInput, 1000);
  return beforeCount;
}

async function assertPricingPreviewWarningsAndProtocols() {
  // 2027 已知年份同样不应出现 2028 缺失提示；只有实际使用 2028 时才提示。
  const preview2027 = await api('/api/v1/ai/pricing/preview', {
    method: 'POST',
    body: {
      expression: EXPRESSION,
      usage: { input: 1000, output: 500, cacheRead: 200, cacheWrite: 0, protocol: 'anthropic' },
      time: '2027-02-05 10:00',
    },
  });
  assert.equal(preview2027.response.status, 200, preview2027.text);
  assert.deepEqual(preview2027.data.data.warnings, [], '2027 试算不应提示 2028 缺失');

  const preview2028 = await api('/api/v1/ai/pricing/preview', {
    method: 'POST',
    body: {
      expression: EXPRESSION,
      usage: { input: 1000, output: 500, cacheRead: 200, cacheWrite: 0, protocol: 'anthropic' },
      time: '2028-01-03 10:00',
    },
  });
  assert.equal(preview2028.response.status, 200, preview2028.text);
  assert.ok(
    preview2028.data.data.warnings.some((message: string) =>
      message.includes('2028 年节假日数据缺失'),
    ),
    preview2028.text,
  );

  // OpenAI 协议下计费输入扣除缓存读，但 len 保持完整输入。
  const openai = await api('/api/v1/ai/pricing/preview', {
    method: 'POST',
    body: {
      expression: 'p * 1000 + len / 1000000',
      usage: { input: 1000, output: 0, cacheRead: 200, cacheWrite: 100, protocol: 'openai' },
      time: '2026-01-05 09:00',
    },
  });
  assert.equal(openai.response.status, 200, openai.text);
  assert.equal(openai.data.data.cost, 0.8011);
  assert.equal(openai.data.data.usage.billableInput, 800);
  assert.equal(openai.data.data.variables.p, 0.0008);
  assert.equal(openai.data.data.variables.len, 1100);

  const unknown = await api('/api/v1/ai/pricing/preview', {
    method: 'POST',
    body: { expression: 'foo + 1', time: '2026-01-05 09:00' },
  });
  assert.equal(unknown.response.status, 422, unknown.text);
  assert.equal(unknown.data.error.code, 'invalid_expression');
  assert.equal(unknown.data.error.details.index, 0);
  assert.equal(unknown.data.error.details.length, 3);
}

async function assertPricingPreviewInvalid(beforeCount: number) {
  // 契约层非法 usage（负数/小数）由 schema 422 拒绝。
  for (const body of [
    { expression: 'p * 2', usage: { input: -1 } },
    { expression: 'p * 2', usage: { input: 1.5 } },
  ]) {
    const bad = await api('/api/v1/ai/pricing/preview', { method: 'POST', body });
    assert.equal(bad.response.status, 422, JSON.stringify(body));
    assert.equal(bad.data.error.code, 'validation_failed');
  }
  // 表达式/时间业务错误统一 422 invalid_expression。
  for (const body of [
    { expression: 'p * 2', time: '2026-13-01 09:00' },
    { expression: 'p.toString()' },
    { expression: '' },
  ]) {
    const bad = await api('/api/v1/ai/pricing/preview', { method: 'POST', body });
    assert.equal(bad.response.status, 422, JSON.stringify(body));
    assert.equal(bad.data.error.code, 'invalid_expression');
  }

  const after = await api('/api/v1/resources');
  assert.equal(after.data.data.length, beforeCount, '试算不得创建资源');
}

test('节假日管理接口：读取、校验、保存、错误不覆盖、恢复内置', async () => {
  await assertHolidayAdminSave();
  const holidayAt = createHolidayPreviewCaller();
  await assertHolidayOverrideActive(holidayAt);
  await assertHolidayOverrideLimits(holidayAt);
});

async function assertHolidayAdminSave() {
  const initial = await api('/api/v1/settings/ai-holidays');
  assert.equal(initial.response.status, 200, initial.text);
  assert.equal(initial.data.data.builtin.version, 'builtin-2026-2027.1');
  assert.deepEqual(initial.data.data.builtin.years, [2026, 2027]);
  assert.equal(initial.data.data.overrides, null);
  assert.equal(initial.data.data.json, '');

  const nonString = await api('/api/v1/settings/ai-holidays', {
    method: 'PUT',
    body: { json: { version: 'x' } },
  });
  assert.equal(nonString.response.status, 422, nonString.text);
  assert.equal(nonString.data.error.code, 'invalid_holidays');

  const invalidJson = await api('/api/v1/settings/ai-holidays', {
    method: 'PUT',
    body: { json: '{bad json' },
  });
  assert.equal(invalidJson.response.status, 422, invalidJson.text);
  assert.equal(invalidJson.data.error.code, 'invalid_holidays');
  assert.ok(Array.isArray(invalidJson.data.error.fieldErrors));
  assert.ok(invalidJson.data.error.fieldErrors.length >= 1);

  const custom = {
    version: 'custom-2028.1',
    source: '国务院办公厅',
    years: {
      2028: {
        holidays: ['2028-01-01', '2028-01-02'],
        workdays: ['2028-01-03'],
      },
    },
  };
  const saved = await api('/api/v1/settings/ai-holidays', {
    method: 'PUT',
    body: { json: JSON.stringify(custom) },
  });
  assert.equal(saved.response.status, 200, saved.text);
  assert.deepEqual(saved.data.data.overrides.years, [2028]);
  assert.equal(saved.data.data.overrides.version, 'custom-2028.1');
  assert.match(saved.data.data.json, /custom-2028\.1/);
}

function createHolidayPreviewCaller() {
  const expression = 'holiday ? fixed(1) : fixed(2)';
  const holidayAt = (time: string) =>
    api('/api/v1/ai/pricing/preview', {
      method: 'POST',
      body: { expression, time },
    });
  return holidayAt;
}

async function assertHolidayOverrideActive(
  holidayAt: ReturnType<typeof createHolidayPreviewCaller>,
) {
  const jan1 = await holidayAt('2028-01-01 10:00');
  assert.equal(jan1.data.data.cost, 1);
  assert.equal(jan1.data.data.holiday, true);
  assert.deepEqual(jan1.data.data.warnings, [], '覆盖 2028 后不应再提示缺失');
  const jan3 = await holidayAt('2028-01-03 10:00');
  assert.equal(jan3.data.data.cost, 2);
  assert.equal(jan3.data.data.holiday, false);
  assert.equal(jan3.data.data.workday, true);
  assert.equal(jan3.data.data.weekday, 1);
}

async function assertHolidayOverrideLimits(
  holidayAt: ReturnType<typeof createHolidayPreviewCaller>,
) {
  // 非法覆盖不能覆盖已保存的自定义表。
  const overlapping = {
    version: 'broken',
    years: {
      2028: { holidays: ['2028-01-01'], workdays: ['2028-01-01'] },
    },
  };
  const rejected = await api('/api/v1/settings/ai-holidays', {
    method: 'PUT',
    body: { json: JSON.stringify(overlapping) },
  });
  assert.equal(rejected.response.status, 422, rejected.text);
  assert.ok(
    rejected.data.error.fieldErrors.some((item: { message: string }) =>
      /同时出现/.test(item.message),
    ),
    rejected.text,
  );
  const stillCustom = await api('/api/v1/settings/ai-holidays');
  assert.equal(stillCustom.data.data.overrides.version, 'custom-2028.1');
  const stillHoliday = await holidayAt('2028-01-01 10:00');
  assert.equal(stillHoliday.data.data.cost, 1);

  // 3.0 覆盖存储上限 256 KiB，由接口返回 413，不落库。
  const oversize = await api('/api/v1/settings/ai-holidays', {
    method: 'PUT',
    body: {
      json: JSON.stringify({
        version: 'v',
        source: 'x'.repeat(300 * 1024),
        years: { 2028: { holidays: [], workdays: [] } },
      }),
    },
  });
  assert.equal(oversize.response.status, 413, oversize.text);
  assert.equal(oversize.data.error.code, 'payload_too_large');

  const reset = await api('/api/v1/settings/ai-holidays/reset', { method: 'POST' });
  assert.equal(reset.response.status, 200, reset.text);
  assert.equal(reset.data.data.overrides, null);
  assert.equal(reset.data.data.json, '');

  const missing = await holidayAt('2028-01-01 10:00');
  assert.equal(missing.data.data.cost, 2);
  assert.equal(missing.data.data.holiday, false);
  assert.ok(
    missing.data.data.warnings.some((message: string) => message.includes('2028 年节假日数据缺失')),
    missing.text,
  );
}

test('公开网关不泄露表达式内容与新增计费字段', async () => {
  const marker = 'BILLING_SECRET_MARKER_9f31';
  const saved = await updateResource(resourceId, {
    ai: {
      pricing: {
        mode: 'expression',
        expression: `tier("${marker}", fixed(0.01))`,
      },
    },
  });
  assert.equal(saved.response.status, 200, saved.text);
  try {
    for (const pathname of ['', '/v1/models', '/v1/models/api-mock-model']) {
      const result = await gateway(pathname);
      assert.equal(result.response.status, 200, `${pathname}: ${result.text}`);
      assert.ok(!result.text.includes(marker), `${pathname} 泄露表达式内容`);
      assertNoBillingFields(JSON.parse(result.text));
    }
  } finally {
    const restored = await updateResource(resourceId, {
      ai: {
        pricing: {
          mode: 'usage',
          expression: '',
          input: 1,
          output: 2,
          cacheWrite: 0.5,
          cacheRead: 0.1,
          request: 0.75,
          multiplier: 2,
        },
      },
    });
    assert.equal(restored.response.status, 200, restored.text);
  }
});

test('测试连接不受计费输入影响', async () => {
  const result = await api('/api/v1/ai/models/actions/test', {
    method: 'POST',
    body: {
      resourceId,
      ai: {
        endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'api-mock-model',
        auth: 'none',
        // 非法表达式在“测试连接”路径不参与校验（validatePricing:false）。
        pricing: { mode: 'expression', expression: 'not valid +' },
      },
    },
  });
  assert.equal(result.response.status, 200, result.text);
  assert.equal(result.data.data.result.ok, true);
});

test('公开网关信息与模型列表不泄露计费字段', async () => {
  for (const pathname of ['', '/v1/models', '/v1/models/api-mock-model']) {
    const result = await gateway(pathname);
    assert.equal(result.response.status, 200, `${pathname}: ${result.text}`);
    const parsed = JSON.parse(result.text);
    assertNoBillingFields(parsed);
  }
});

test('重启服务后三种计费字段保留，新增列迁移幂等', async () => {
  await stopServer();
  await startServer();
  const login = await api('/api/v1/auth/login', {
    method: 'POST',
    auth: false,
    body: { username: USERNAME, password: PASSWORD },
  });
  assert.equal(login.response.status, 200, login.text);
  cookie = login.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
  const read = await api(`/api/v1/resources/${resourceId}`);
  assert.equal(read.response.status, 200, read.text);
  assert.deepEqual(read.data.data.ai.pricing, {
    mode: 'usage',
    expression: '',
    input: 1,
    output: 2,
    cacheWrite: 0.5,
    cacheRead: 0.1,
    request: 0.75,
    multiplier: 2,
    configured: true,
  });

  const expressionRead = await api(`/api/v1/resources/${expressionResourceId}`);
  assert.equal(expressionRead.response.status, 200, expressionRead.text);
  assert.equal(expressionRead.data.data.ai.pricing.mode, 'expression');
  assert.equal(expressionRead.data.data.ai.pricing.expression, EXPRESSION);
  assert.equal(expressionRead.data.data.ai.pricing.input, 1);
  assert.equal(expressionRead.data.data.ai.pricing.request, 0.75);
});
