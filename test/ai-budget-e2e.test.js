import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

/*
 * D8 端到端：真实启动 server.js，上游为本地假服务器。
 * 覆盖未配置预算的 1.29.1 行为、聚合硬限额 429、全局开关、
 * 上游多 key 失败转移、入站鉴权不变、管理 API/审计不泄露密钥。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-budget-e2e-'));
const UPSTREAM_SECRETS = [
  'sk-plain-upstream-key',
  'sk-budget-upstream-key',
  'sk-bad-default-key',
  'sk-good-extra-key',
];

let mock = null;
let mockPort = 0;
let child = null;
let base = '';
let cookie = '';
let serverLog = '';
const upstreamRequests = [];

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

function sendJson(res, status, value) {
  const text = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

function requestKey(req) {
  const apiKey = String(req.headers['x-api-key'] || '');
  if (apiKey) return apiKey;
  return String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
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
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

async function gateway(slug, pathname, { token, method = 'GET', body } = {}) {
  const headers = {};
  if (token) headers['x-api-key'] = token;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${base}/cc/${slug}${pathname}`, {
    method,
    headers,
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

function messageBody() {
  return {
    model: 'client-model',
    max_tokens: 32,
    messages: [{ role: 'user', content: 'hello' }],
  };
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
      /* 尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

async function createModel(slug, key) {
  const result = await api('/api/resources', {
    method: 'POST',
    body: {
      name: slug,
      slug,
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'anthropic',
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'mock-model',
        auth: 'x-api-key',
        allowPrivate: true,
        apiKey: key,
      },
    },
  });
  assert.equal(result.response.status, 201, result.text);
  return result.json.resource;
}

async function createAggregate(slug, token, modelId, { failover = false } = {}) {
  const modelIds = Array.isArray(modelId) ? modelId : [modelId];
  const result = await api('/api/aggregates', {
    method: 'POST',
    body: {
      name: slug,
      slug,
      kind: 'ai',
      enabled: true,
      accessToken: token,
      config: { modelIds, strategy: 'first', failover },
    },
  });
  assert.equal(result.response.status, 201, result.text);
  return result.json.aggregate;
}

let plain;
let budget;
let multi;
let plainAggregate;
let budgetAggregate;
let warnAggregate;

async function startServer() {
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
      AI_THINKING_MODE: 'off',
      TRUST_PROXY: '127.0.0.1',
      PROXY_SECRET: '',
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
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 3000);
    current.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  if (current.exitCode === null) current.kill('SIGKILL');
}

test.before(async () => {
  await startBudgetMockServer();
  await seedBudgetE2eEntities();
});

async function startBudgetMockServer() {
  mock = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      let body;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = raw;
      }
      const key = requestKey(req);
      upstreamRequests.push({ method: req.method, url: req.url, key, body });

      if (req.method === 'POST' && req.url === '/v1/messages') {
        if (key.includes('bad')) {
          sendJson(res, 401, {
            type: 'error',
            error: { type: 'authentication_error', message: 'invalid api key' },
          });
          return;
        }
        sendJson(res, 200, {
          id: 'msg_d8_mock',
          type: 'message',
          role: 'assistant',
          model: 'mock-model',
          content: [{ type: 'text', text: 'ok' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 5 },
        });
        return;
      }
      sendJson(res, 404, { error: { message: 'not found' } });
    });
  });
  await new Promise((resolve, reject) => {
    mock.once('error', reject);
    mock.listen(0, '127.0.0.1', resolve);
  });
  mockPort = mock.address().port;
}

async function seedBudgetE2eEntities() {
  await startServer();

  const setup = await api('/api/auth/setup', {
    method: 'POST',
    body: { username: 'd8test', password: 'd8-test-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ');

  plain = await createModel('d8-plain-model', 'sk-plain-upstream-key');
  budget = await createModel('d8-budget-model', 'sk-budget-upstream-key');
  multi = await createModel('d8-multi-model', 'sk-bad-default-key');

  plainAggregate = await createAggregate('d8-plain', 'd8-plain-token', plain.id);
  budgetAggregate = await createAggregate('d8-budget', 'd8-budget-token', budget.id);
  await createAggregate('d8-multi', 'd8-multi-token', multi.id);
  warnAggregate = await createAggregate('d8-warn', 'd8-warn-token', plain.id);

  const allBad = await createModel('d8-allbad-model', 'sk-bad-key-1');
  for (const key of ['sk-bad-key-2', 'sk-bad-key-3']) {
    const created = await api(`/api/resources/${allBad.id}/ai-upstream-keys`, {
      method: 'POST',
      body: { name: key, key, weight: 10, enabled: true },
    });
    assert.equal(created.response.status, 201, created.text);
  }
  const fallback = await createModel('d8-fallback-model', 'sk-fallback-key');
  await createAggregate('d8-failover', 'd8-failover-token', [allBad.id, fallback.id], {
    failover: true,
  });
}

test.after(async () => {
  await stopServer();
  if (mock) {
    await new Promise((resolve) => mock.close(resolve));
  }
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* 保留临时目录即可 */
  }
});

test.beforeEach(() => {
  upstreamRequests.length = 0;
});

test('未配置预算：响应状态/头与 1.29.1 一致，用量统计为空态', async () => {
  const modelList = await gateway('d8-plain', '/v1/models', {
    token: 'd8-plain-token',
  });
  assert.equal(modelList.response.status, 200, modelList.text);
  assert.equal(modelList.response.headers.get('retry-after'), null);
  assert.equal(modelList.response.headers.get('x-budget-reset-at'), null);

  const wrong = await gateway('d8-plain', '/v1/models', { token: 'wrong-token' });
  assert.equal(wrong.response.status, 401, wrong.text);

  const result = await gateway('d8-plain', '/v1/messages', {
    token: 'd8-plain-token',
    method: 'POST',
    body: messageBody(),
  });
  assert.equal(result.response.status, 200, result.text);
  assert.equal(result.response.headers.get('retry-after'), null);
  assert.equal(result.response.headers.get('x-budget-reset-at'), null);
  assert.equal(result.json.usage.input_tokens, 10);
  assert.equal(upstreamRequests.length, 1);

  const usage = await api('/api/ai/usage?scope=aggregate&period=day');
  assert.equal(usage.response.status, 200, usage.text);
  assert.deepEqual(usage.json.items, []);
  assert.equal(usage.json.enforcement, true);
});

test('聚合硬限额：第二次请求 429，带 Retry-After、resetAt；全局关闭后放行，重新打开立即恢复', async () => {
  await assertAggregateHardLimit();
  await assertBudgetEnforcementToggle();
});

async function assertAggregateHardLimit() {
  const updated = await api(`/api/aggregates/${budgetAggregate.id}/ai-budget`, {
    method: 'PUT',
    body: { budget: { enabled: true, dailyTokens: 1 } },
  });
  assert.equal(updated.response.status, 200, updated.text);
  assert.equal(updated.json.budget.dailyTokens, 1);

  const first = await gateway('d8-budget', '/v1/messages', {
    token: 'd8-budget-token',
    method: 'POST',
    body: messageBody(),
  });
  assert.equal(first.response.status, 200, first.text);
  assert.equal(first.response.headers.get('retry-after'), null);
  assert.equal(upstreamRequests.length, 1);
  assert.equal(upstreamRequests[0].key, 'sk-budget-upstream-key');

  const second = await gateway('d8-budget', '/v1/messages', {
    token: 'd8-budget-token',
    method: 'POST',
    body: messageBody(),
  });
  assert.equal(second.response.status, 429, second.text);
  const retryAfter = Number(second.response.headers.get('retry-after'));
  assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 86400);
  const resetAt = second.response.headers.get('x-budget-reset-at');
  assert.ok(resetAt);
  assert.equal(second.json.type, 'error');
  assert.equal(second.json.error.code, 'ai_budget_exceeded');
  assert.equal(second.json.error.resetAt, resetAt);
  assert.equal(second.json.error.retryAfter, retryAfter);
  assert.ok(!second.text.includes('sk-budget-upstream-key'));
  assert.equal(upstreamRequests.length, 1, '预算拦截不应请求上游');

  const usage = await api('/api/ai/usage?scope=aggregate&period=day');
  assert.equal(usage.response.status, 200, usage.text);
  assert.equal(usage.json.items.length, 1);
  assert.equal(usage.json.items[0].scopeId, budgetAggregate.id);
  assert.equal(usage.json.items[0].tokens, 15);
  assert.equal(usage.json.items[0].status, 'limit');
  assert.equal(usage.json.items[0].limits.tokens, 1);
  assert.ok(!JSON.stringify(usage.json).includes('sk-budget-upstream-key'));
}

async function assertBudgetEnforcementToggle() {
  const off = await api('/api/settings', {
    method: 'PUT',
    body: { aiBudgetEnforcement: false },
  });
  assert.equal(off.response.status, 200, off.text);
  const bypass = await gateway('d8-budget', '/v1/messages', {
    token: 'd8-budget-token',
    method: 'POST',
    body: messageBody(),
  });
  assert.equal(bypass.response.status, 200, bypass.text);
  assert.equal(bypass.response.headers.get('retry-after'), null);
  assert.equal(upstreamRequests.length, 2);

  const on = await api('/api/settings', {
    method: 'PUT',
    body: { aiBudgetEnforcement: true },
  });
  assert.equal(on.response.status, 200, on.text);
  const blockedAgain = await gateway('d8-budget', '/v1/messages', {
    token: 'd8-budget-token',
    method: 'POST',
    body: messageBody(),
  });
  assert.equal(blockedAgain.response.status, 429, blockedAgain.text);
  assert.equal(upstreamRequests.length, 2);
}

test('模型预算 API：非法值 400，0 额度可保存并回读', async () => {
  const invalid = await api(`/api/resources/${plain.id}/ai-budget`, {
    method: 'PUT',
    body: { budget: { enabled: true, dailyTokens: -1 } },
  });
  assert.equal(invalid.response.status, 400, invalid.text);
  assert.match(invalid.text, /Token|预算/);

  const saved = await api(`/api/resources/${plain.id}/ai-budget`, {
    method: 'PUT',
    body: { budget: { enabled: true, dailyTokens: 0 }, keyStrategy: 'first' },
  });
  assert.equal(saved.response.status, 200, saved.text);
  assert.equal(saved.json.budget.dailyTokens, 0);
  assert.equal(saved.json.keyStrategy, 'first');

  const read = await api(`/api/resources/${plain.id}/ai-budget`);
  assert.equal(read.response.status, 200, read.text);
  assert.equal(read.json.budget.dailyTokens, 0);
  assert.equal(read.json.keyStrategy, 'first');
  assert.ok(read.json.usage.day.periodKey);
  assert.ok(read.json.usage.month.periodKey);

  // 清理，避免影响其他用例。
  const cleared = await api(`/api/resources/${plain.id}/ai-budget`, {
    method: 'PUT',
    body: { budget: null, keyStrategy: 'rotate' },
  });
  assert.equal(cleared.response.status, 200, cleared.text);
  assert.equal(cleared.json.budget, null);
});

test('warn 模式：达到硬限额仍返回 200，仅告警', async () => {
  const updated = await api(`/api/aggregates/${warnAggregate.id}/ai-budget`, {
    method: 'PUT',
    body: { budget: { enabled: true, dailyTokens: 15, hardAction: 'warn' } },
  });
  assert.equal(updated.response.status, 200, updated.text);

  const first = await gateway('d8-warn', '/v1/messages', {
    token: 'd8-warn-token',
    method: 'POST',
    body: messageBody(),
  });
  assert.equal(first.response.status, 200, first.text);
  const second = await gateway('d8-warn', '/v1/messages', {
    token: 'd8-warn-token',
    method: 'POST',
    body: messageBody(),
  });
  assert.equal(second.response.status, 200, second.text);
  assert.equal(second.response.headers.get('retry-after'), null);
  assert.equal(upstreamRequests.length, 2);

  const usage = await api('/api/ai/usage?scope=aggregate&period=day');
  const item = usage.json.items.find((entry) => entry.scopeId === warnAggregate.id);
  assert.ok(item);
  assert.equal(item.hardAction, 'warn');
  assert.equal(item.status, 'warn');
  assert.equal(item.tokens, 30);
});

test('并发 5 个请求：全部完成，计数等于实际完成数并落盘', async () => {
  const updated = await api(`/api/aggregates/${plainAggregate.id}/ai-budget`, {
    method: 'PUT',
    body: { budget: { enabled: true, dailyTokens: 1000 } },
  });
  assert.equal(updated.response.status, 200, updated.text);

  const before = await api('/api/ai/usage?scope=aggregate&period=day');
  const beforeItem = before.json.items.find((entry) => entry.scopeId === plainAggregate.id);
  const baseRequests = beforeItem?.requests || 0;
  const baseTokens = beforeItem?.tokens || 0;
  const baseTokensIn = beforeItem?.tokensIn || 0;
  const baseTokensOut = beforeItem?.tokensOut || 0;

  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      gateway('d8-plain', '/v1/messages', {
        token: 'd8-plain-token',
        method: 'POST',
        body: messageBody(),
      })
    )
  );
  assert.deepEqual(results.map((result) => result.response.status), [200, 200, 200, 200, 200]);
  assert.equal(upstreamRequests.length, 5);

  const usage = await api('/api/ai/usage?scope=aggregate&period=day');
  const item = usage.json.items.find((entry) => entry.scopeId === plainAggregate.id);
  assert.ok(item);
  assert.equal(item.requests - baseRequests, 5);
  assert.equal(item.tokens - baseTokens, 75);
  assert.equal(item.status, 'ok');

  // 计数落在 SQLite 文件里，重启不会丢（重启后读数见下一条用例）。
  const { Database } = await import('node:sqlite');
  const disk = new Database(path.join(dataDir, 'subdeck.db'));
  try {
    const row = disk
      .prepare(
        `SELECT requests, tokens_in, tokens_out FROM ai_usage_counters
         WHERE scope_type = 'aggregate' AND scope_id = ? AND period_type = 'day'`
      )
      .get(plainAggregate.id);
    assert.equal(Number(row.requests) - baseRequests, 5);
    assert.equal(Number(row.tokens_in) - baseTokensIn, 50);
    assert.equal(Number(row.tokens_out) - baseTokensOut, 25);
  } finally {
    disk.close();
  }
});

test('上游多 key：默认 key 失败后自动切备用；冷却期内不再打默认 key', async () => {
  await assertMultiKeyFailover();
  await assertMultiKeyAuditAndInbound();
});

async function assertMultiKeyFailover() {
  const strategy = await api(`/api/resources/${multi.id}/ai-budget`, {
    method: 'PUT',
    body: { budget: null, keyStrategy: 'first' },
  });
  assert.equal(strategy.response.status, 200, strategy.text);

  const created = await api(`/api/resources/${multi.id}/ai-upstream-keys`, {
    method: 'POST',
    body: { name: '备用 key', key: 'sk-good-extra-key', weight: 10, enabled: true },
  });
  assert.equal(created.response.status, 201, created.text);
  assert.ok(!created.text.includes('sk-good-extra-key'));

  const list = await api(`/api/resources/${multi.id}/ai-upstream-keys`);
  assert.equal(list.response.status, 200, list.text);
  assert.equal(list.json.count, 2);
  assert.equal(list.json.strategy, 'first');
  assert.ok(!list.text.includes('sk-good-extra-key'));
  assert.ok(!list.text.includes('sk-bad-default-key'));
  assert.ok(list.json.defaultKey.mask.includes('…'));
  assert.ok(list.json.items[0].mask.includes('…'));

  const first = await gateway('d8-multi', '/v1/messages', {
    token: 'd8-multi-token',
    method: 'POST',
    body: messageBody(),
  });
  assert.equal(first.response.status, 200, first.text);
  assert.deepEqual(
    upstreamRequests.map((request) => request.key),
    ['sk-bad-default-key', 'sk-good-extra-key']
  );
}

async function assertMultiKeyAuditAndInbound() {
  // 默认 key 进入 401 冷却，后续请求直接命中备用 key。
  upstreamRequests.length = 0;
  const second = await gateway('d8-multi', '/v1/messages', {
    token: 'd8-multi-token',
    method: 'POST',
    body: messageBody(),
  });
  assert.equal(second.response.status, 200, second.text);
  assert.deepEqual(
    upstreamRequests.map((request) => request.key),
    ['sk-good-extra-key']
  );

  // 管理端审计只记录名称/状态/数量，不出现 key 明文。
  const audit = await api('/api/logs/audit?pageSize=100&q=ai_upstream_key');
  assert.equal(audit.response.status, 200, audit.text);
  const actions = audit.json.items.map((item) => item.action);
  assert.ok(actions.includes('resource.ai_upstream_key_create'));
  const serialized = JSON.stringify(audit.json);
  for (const secret of UPSTREAM_SECRETS) {
    assert.ok(!serialized.includes(secret), `审计不应包含 ${secret}`);
  }

  // 不新增入站 ai-keys API：访问应 404。
  const inboundKeys = await api(`/api/aggregates/${budgetAggregate.id}/ai-keys`);
  assert.equal(inboundKeys.response.status, 404, inboundKeys.text);
  const resourceKeys = await gateway('d8-multi', '/v1/ai-keys', {
    token: 'd8-multi-token',
  });
  assert.equal(resourceKeys.response.status, 404, resourceKeys.text);
}

test('3 个 key 全失败/全冷却：跳过该模型走既有故障转移，客户端只看到 200', async () => {
  const first = await gateway('d8-failover', '/v1/messages', {
    token: 'd8-failover-token',
    method: 'POST',
    body: messageBody(),
  });
  assert.equal(first.response.status, 200, first.text);
  assert.deepEqual(
    upstreamRequests.map((request) => request.key),
    ['sk-bad-key-1', 'sk-bad-key-2', 'sk-bad-key-3', 'sk-fallback-key']
  );

  upstreamRequests.length = 0;
  const second = await gateway('d8-failover', '/v1/messages', {
    token: 'd8-failover-token',
    method: 'POST',
    body: messageBody(),
  });
  assert.equal(second.response.status, 200, second.text);
  assert.deepEqual(
    upstreamRequests.map((request) => request.key),
    ['sk-fallback-key']
  );
  assert.ok(!first.text.includes('sk-bad-key-1'));
  assert.ok(!second.text.includes('sk-bad-key-1'));
});

test('重启后预算配置与计数保留，硬限额立即恢复', async () => {
  await stopServer();
  await startServer();
  const login = await api('/api/auth/login', {
    method: 'POST',
    body: { username: 'd8test', password: 'd8-test-password-123' },
  });
  assert.equal(login.response.status, 200, login.text);
  cookie = login.response.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ');

  const budgetRead = await api(`/api/aggregates/${budgetAggregate.id}/ai-budget`);
  assert.equal(budgetRead.response.status, 200, budgetRead.text);
  assert.equal(budgetRead.json.budget.dailyTokens, 1);
  assert.equal(budgetRead.json.usage.day.tokens, 30);

  const usage = await api('/api/ai/usage?scope=aggregate&period=day');
  const item = usage.json.items.find((entry) => entry.scopeId === budgetAggregate.id);
  assert.ok(item);
  assert.equal(item.tokens, 30);
  assert.equal(item.requests, 2);
  assert.equal(item.status, 'limit');

  const blocked = await gateway('d8-budget', '/v1/messages', {
    token: 'd8-budget-token',
    method: 'POST',
    body: messageBody(),
  });
  assert.equal(blocked.response.status, 429, blocked.text);
  assert.ok(blocked.response.headers.get('retry-after'));
});
