import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-pricing-api-test-'));
const USERNAME = 'pricingtest';
const PASSWORD = 'pricing-test-password-123';
const TOKEN = 'pricing-api-gateway-token';

let child = null;
let base = '';
let cookie = '';
let serverLog = '';
let mock = null;
let mockPort = 0;
let resourceId = 0;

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

async function waitForServer(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`临时服务提前退出（${child.exitCode}）：\n${serverLog}`);
    }
    try {
      const response = await fetch(`${base}/api/auth/me`);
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
  child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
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

async function api(pathname, { method = 'GET', body, auth = true } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (auth && cookie) headers.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { response, data, text };
}

async function gateway(pathname) {
  const response = await fetch(`${base}/cc/pricing-api${pathname}`, {
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  const text = await response.text();
  return { response, text };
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
]);

function assertNoBillingFields(value, at = '$') {
  if (value === null || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    assert.ok(!BILLING_KEYS.has(key), `${at}.${key} 不应出现在公开响应中`);
    assertNoBillingFields(item, `${at}.${key}`);
  }
}

test.before(async () => {
  mock = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const text = JSON.stringify({
        id: 'mock-completion',
        object: 'chat.completion',
        model: 'api-mock-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      });
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(text),
      });
      res.end(text);
    });
  });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  mockPort = mock.address().port;

  await startServer();
  const setup = await api('/api/auth/setup', {
    method: 'POST',
    auth: false,
    body: { username: USERNAME, password: PASSWORD },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ');

  const created = await api('/api/resources', {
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
        allowPrivate: true,
        pricing: {
          enabled: true,
          inputPrice: '1',
          outputPrice: '2',
          cacheWritePrice: '0.5',
          cacheReadPrice: '0.1',
          requestPrice: '0.75',
          multiplier: '2',
        },
      },
    },
  });
  assert.equal(created.response.status, 201, created.text);
  resourceId = created.data.resource.id;
  assert.deepEqual(created.data.resource.ai.pricing, {
    input: 1,
    output: 2,
    cacheWrite: 0.5,
    cacheRead: 0.1,
    request: 0.75,
    multiplier: 2,
    configured: true,
  });

  const aggregate = await api('/api/aggregates', {
    method: 'POST',
    body: {
      name: 'API 计费聚合',
      slug: 'pricing-api',
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: { modelIds: [resourceId], strategy: 'first', failover: false },
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);
});

test.after(async () => {
  await stopServer();
  if (mock) {
    await new Promise((resolve) => mock.close(resolve));
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('管理员接口返回计费字段，列表接口不丢失', async () => {
  const listed = await api('/api/resources');
  assert.equal(listed.response.status, 200, listed.text);
  const item = listed.data.items.find((row) => row.id === resourceId);
  assert.ok(item);
  assert.deepEqual(item.ai.pricing, {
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
  const current = await api(`/api/resources/${resourceId}`);
  assert.equal(current.response.status, 200, current.text);
  const invalid = await api(`/api/resources/${resourceId}`, {
    method: 'PUT',
    body: {
      name: current.data.resource.name,
      revision: current.data.resource.revision,
      ai: { pricing: { enabled: true, inputPrice: 'abc' } },
    },
  });
  assert.equal(invalid.response.status, 400, invalid.text);
  assert.ok(invalid.data.error.errors.some((message) => message.includes('半角数字')));

  const after = await api(`/api/resources/${resourceId}`);
  assert.deepEqual(after.data.resource.ai.pricing, {
    input: 1,
    output: 2,
    cacheWrite: 0.5,
    cacheRead: 0.1,
    request: 0.75,
    multiplier: 2,
    configured: true,
  }, '非法保存不能改动已保存计费');
});

test('请求价格支持别名、未提交保留与空白归零', async () => {
  const current = await api(`/api/resources/${resourceId}`);
  assert.equal(current.response.status, 200, current.text);
  const base = current.data.resource;
  const update = (ai) => api(`/api/resources/${resourceId}`, {
    method: 'PUT',
    body: { name: base.name, ai },
  });

  // 主入参：嵌套 ai.pricing.requestPrice。
  let saved = await update({ pricing: { requestPrice: '0.25' } });
  assert.equal(saved.response.status, 200, saved.text);
  assert.equal(saved.data.resource.ai.pricing.request, 0.25);

  // 只改其他计费字段时，未提交的请求价格保留旧值。
  saved = await update({ pricing: { inputPrice: '1' } });
  assert.equal(saved.response.status, 200, saved.text);
  assert.equal(saved.data.resource.ai.pricing.request, 0.25);

  // 兼容 ai.pricing.request 与平铺 ai.requestPrice 两种旧写法。
  saved = await update({ pricing: { request: '0.5' } });
  assert.equal(saved.response.status, 200, saved.text);
  assert.equal(saved.data.resource.ai.pricing.request, 0.5);

  saved = await update({ requestPrice: '0.6' });
  assert.equal(saved.response.status, 200, saved.text);
  assert.equal(saved.data.resource.ai.pricing.request, 0.6);

  // 显式空白按 0，允许把请求费清零。
  saved = await update({ pricing: { requestPrice: '   ' } });
  assert.equal(saved.response.status, 200, saved.text);
  assert.equal(saved.data.resource.ai.pricing.request, 0);

  // 恢复 0.75，供后面的重启持久化断言使用。
  saved = await update({ pricing: { requestPrice: '0.75' } });
  assert.equal(saved.response.status, 200, saved.text);

  // 非法请求价格给出带字段名的可读错误，且不改动已保存值。
  const invalid = await update({ pricing: { requestPrice: '1e3' } });
  assert.equal(invalid.response.status, 400, invalid.text);
  assert.ok(invalid.data.error.errors.some((message) => message.includes('每次请求价格')));
  const after = await api(`/api/resources/${resourceId}`);
  assert.equal(after.response.status, 200, after.text);
  assert.equal(after.data.resource.ai.pricing.request, 0.75);
});

test('测试连接不受计费输入影响', async () => {
  const result = await api('/api/ai/models/test', {
    method: 'POST',
    body: {
      resourceId,
      ai: {
        endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'api-mock-model',
        auth: 'none',
        allowPrivate: true,
        pricing: { enabled: true, inputPrice: 'not-a-number', multiplier: '1e3' },
      },
    },
  });
  assert.equal(result.response.status, 200, result.text);
  assert.equal(result.data.result.ok, true);
});

test('公开网关信息与模型列表不泄露计费字段', async () => {
  for (const pathname of ['', '/v1/models', '/v1/models/api-mock-model']) {
    const result = await gateway(pathname);
    assert.equal(result.response.status, 200, `${pathname}: ${result.text}`);
    const parsed = JSON.parse(result.text);
    assertNoBillingFields(parsed);
  }
});

test('重启服务后计费字段保留，新增列迁移幂等', async () => {
  await stopServer();
  await startServer();
  const login = await api('/api/auth/login', {
    method: 'POST',
    auth: false,
    body: { username: USERNAME, password: PASSWORD },
  });
  assert.equal(login.response.status, 200, login.text);
  cookie = login.response.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ');
  const read = await api(`/api/resources/${resourceId}`);
  assert.equal(read.response.status, 200, read.text);
  assert.deepEqual(read.data.resource.ai.pricing, {
    input: 1,
    output: 2,
    cacheWrite: 0.5,
    cacheRead: 0.1,
    request: 0.75,
    multiplier: 2,
    configured: true,
  });
});
