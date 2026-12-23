/*
 * AI-2-1 网关探测豁免：HEAD/GET /ai/<slug>/api/hello 的连接预热探测。
 *
 * 覆盖 AC-01～AC-04：无凭据 200 且零副作用、带凭据照常校验、豁免面只有精确路径、
 * 访问日志照记。上游用本地计数桩，探测不得触达；预算用尽、停用、到期、无密钥、
 * 不存在的聚合都要维持 404。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { generateSecretKey } from '../src/platform/crypto.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'probe-test-gateway-token';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-probe-test-'));
const dbPath = path.join(dataDir, 'subdeck.db');
// 3.0 空库不生成 secret.key；AI 资源写 API Key 需要配对 key（见 schema-3.0 §9）。
generateSecretKey(path.join(dataDir, 'secret.key'));

let mock: http.Server | null = null;
let mockPort = 0;
let child: ChildProcess | null = null;
let base = '';
let cookie = '';
let serverLog = '';
let upstreamRequests = 0;
let budgetAggregateId = 0;

type ProbeRow = {
  kind: string;
  target_type: string;
  target_name: string;
  slug: string;
  variant: string;
  method: string;
  path: string;
  status: number;
  input_tokens: number;
  output_tokens: number;
  detail: string;
};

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

function listen(server: http.Server) {
  return new Promise<void>((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', resolve);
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

async function api(
  pathname: string,
  { method = 'GET', body }: { method?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {};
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

async function gateway(
  slug: string,
  pathname: string,
  {
    method = 'GET',
    headers = {},
    body,
  }: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
) {
  const finalHeaders: Record<string, string> = { ...headers };
  if (body !== undefined) finalHeaders['content-type'] = 'application/json';
  const response = await fetch(`${base}/ai/${slug}${pathname}`, {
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

function openDb() {
  const database = new Database(dbPath);
  database.exec('PRAGMA busy_timeout = 5000');
  return database;
}

/** 落库走子进程内有界队列（W1-2）：轮询直读库文件直到条件满足（预算 ≥3 秒）。 */
async function waitForDbRows<T>(read: () => T, ok: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 4000;
  let value = read();
  while (!ok(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    value = read();
  }
  return value;
}

function readUsageTotals() {
  const database = openDb();
  try {
    return database
      .prepare(
        `SELECT COALESCE(SUM(requests), 0) AS requests,
                COALESCE(SUM(tokens_in), 0) AS tokens_in,
                COALESCE(SUM(tokens_out), 0) AS tokens_out
           FROM ai_usage_counters`,
      )
      .get();
  } finally {
    database.close();
  }
}

function readBudgetCounter(aggregateId: number) {
  const database = openDb();
  try {
    return database
      .prepare(
        `SELECT scope_type, scope_id, period_type, period_key, tokens_in, tokens_out,
                requests, billable_requests
           FROM ai_usage_counters
          WHERE scope_type = 'aggregate' AND scope_id = ?`,
      )
      .get(Number(aggregateId));
  } finally {
    database.close();
  }
}

function readNotificationCounts() {
  const database = openDb();
  try {
    const deliveries = database.prepare('SELECT COUNT(*) AS n FROM notification_deliveries').get();
    const eventState = database.prepare('SELECT COUNT(*) AS n FROM notification_event_state').get();
    assert.ok(deliveries);
    assert.ok(eventState);
    return {
      deliveries: Number(deliveries.n),
      eventState: Number(eventState.n),
    };
  } finally {
    database.close();
  }
}

function readProbeRows(slug: string) {
  const database = openDb();
  try {
    return database
      .prepare(
        `SELECT kind, target_type, target_name, slug, variant, method, path, status,
                input_tokens, output_tokens, detail
           FROM access_logs
          WHERE slug = ? AND variant = '/api/hello'
          ORDER BY id`,
      )
      .all(slug) as ProbeRow[];
  } finally {
    database.close();
  }
}

function handleMockRequest(req: http.IncomingMessage, res: http.ServerResponse) {
  upstreamRequests += 1;
  req.resume();
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'msg_probe_mock',
        type: 'message',
        role: 'assistant',
        model: 'probe-model',
        content: [{ type: 'text', text: 'pong' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
  });
}

async function createResource() {
  const resource = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'Probe Mock',
      slug: 'probe-mock',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'anthropic',
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'probe-model',
        models: [{ model: 'probe-model', mappings: ['probe-model', 'client-model'], type: 'chat' }],
        auth: 'x-api-key',
        apiKey: 'probe-upstream-key',
      },
    },
  });
  assert.equal(resource.response.status, 201, resource.text);
  return resource.json.data.resource;
}

async function createAggregate(body: unknown) {
  const created = await api('/api/v1/aggregates', { method: 'POST', body });
  assert.equal(created.response.status, 201, created.text);
  return created.json.data.aggregate;
}

async function flushViaAdminApi() {
  const result = await api('/api/v1/stats/traffic?range=24h');
  assert.equal(result.response.status, 200, result.text);
}

async function createProbeAggregates(config: {
  modelIds: number[];
  strategy: string;
  failover: boolean;
}) {
  const specs = [
    { name: 'Probe On', slug: 'probe-on', enabled: true },
    { name: 'Probe Off', slug: 'probe-off', enabled: false },
    {
      name: 'Probe Exp',
      slug: 'probe-exp',
      enabled: true,
      expiresAt: '2020-01-01T00:00:00.000Z',
    },
    { name: 'Probe Nokey', slug: 'probe-nokey', enabled: true },
  ];
  for (const spec of specs) {
    await createAggregate({ ...spec, kind: 'ai', accessToken: TOKEN, config });
  }
  return createAggregate({
    name: 'Probe Budget',
    slug: 'probe-budget',
    kind: 'ai',
    enabled: true,
    accessToken: TOKEN,
    config: {
      ...config,
      budget: { enabled: true, dailyTokens: 1, hardAction: 'reject' },
    },
  });
}

function seedBudgetCounter(budgetId: number) {
  const database = openDb();
  try {
    database
      .prepare(
        "UPDATE aggregates SET access_token = '', access_keys_migrated = 1 WHERE slug = 'probe-nokey'",
      )
      .run();
    database
      .prepare(
        "DELETE FROM aggregate_access_keys WHERE aggregate_id = (SELECT id FROM aggregates WHERE slug = 'probe-nokey')",
      )
      .run();
    const beijingDay = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    database
      .prepare(
        `INSERT INTO ai_usage_counters
          (scope_type, scope_id, period_type, period_key, tokens_in, tokens_out,
           requests, billable_requests, cost, cost_unknown, characters, audio_seconds,
           images, video_seconds, estimated_requests, updated_at)
         VALUES ('aggregate', ?, 'day', ?, 1000, 1000, 1, 1, 0, 0, 0, 0, 0, 0, 0, ?)`,
      )
      .run(budgetId, beijingDay, new Date().toISOString());
  } finally {
    database.close();
  }
}

test.before(async () => {
  mock = http.createServer(handleMockRequest);
  await listen(mock);
  mockPort = (mock.address() as { port: number }).port;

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
      PROXY_SECRET: '',
      TRUST_PROXY: '127.0.0.1',
      AI_THINKING_MODE: 'off',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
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

  const setup = await api('/api/v1/auth/setup', {
    method: 'POST',
    body: { username: 'probetest', password: 'probe-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');

  const resource = await createResource();
  const config = { modelIds: [resource.id], strategy: 'first', failover: false };
  const budget = await createProbeAggregates(config);
  budgetAggregateId = budget.id;
  seedBudgetCounter(budget.id);
});

test.after(async () => {
  const running = child;
  if (running && running.exitCode === null) {
    running.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      running.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (running.exitCode === null) running.kill('SIGKILL');
  }
  const mockServer = mock;
  if (mockServer) {
    mockServer.close();
    await new Promise((resolve) => mockServer.once('close', resolve));
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('AC-01：无凭据的 HEAD/GET 探测回 200，且没有上游、用量、通知与预算副作用', async () => {
  const usageBefore = readUsageTotals();
  const noticesBefore = readNotificationCounts();
  const upstreamBefore = upstreamRequests;

  const cases: Array<[string, string, Record<string, string>]> = [
    ['HEAD', '/api/hello', {}],
    ['GET', '/api/hello', {}],
    ['HEAD', '/api/hello/', {}],
    ['GET', '/api/hello/', {}],
    ['GET', '/api/hello?token=', {}],
    ['GET', '/api/hello', { authorization: 'Bearer' }],
    ['GET', '/api/hello', { 'x-api-key': '   ' }],
    ['GET', '/api/hello', { 'x-access-token': ' ' }],
  ];
  for (const [method, pathname, headers] of cases) {
    const result = await gateway('probe-on', pathname, { method, headers });
    assert.equal(result.response.status, 200, `${method} ${pathname} 应回 200`);
    assert.equal(result.response.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(result.response.headers.get('cache-control'), 'no-store');
    assert.equal(result.response.headers.get('access-control-allow-origin'), '*');
    assert.ok(result.response.headers.get('request-id'));
    assert.equal(
      result.response.headers.get('x-request-id'),
      result.response.headers.get('request-id'),
    );
    if (method === 'HEAD') {
      assert.equal(result.text, '', 'HEAD 不能有响应体');
    } else {
      assert.deepEqual(result.json, { ok: true });
    }
  }

  // 预算已用尽的聚合：探测仍 200，不读预算也不占预算。
  for (const method of ['HEAD', 'GET']) {
    const result = await gateway('probe-budget', '/api/hello', { method });
    assert.equal(result.response.status, 200, `预算用尽时 ${method} 探测仍应 200`);
  }
  assert.equal(upstreamRequests, upstreamBefore, '探测不得触达上游');
  assert.deepEqual(readUsageTotals(), usageBefore, '探测不得写 AI 用量');
  assert.deepEqual(readNotificationCounts(), noticesBefore, '探测不得触发失败通知');

  // 对照：同一聚合的业务请求确实被预算拦下（429），证明上面的探测没有读预算。
  const blocked = await gateway('probe-budget', '/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(blocked.response.status, 429, `预算应拦截业务请求：${blocked.text}`);
});

test('AC-09：探测前后预算已用额度不变，业务请求仍被预算拦下', async () => {
  const before = readBudgetCounter(budgetAggregateId);
  assert.ok(before, '预算聚合应有用量计数行');
  for (const method of ['HEAD', 'GET']) {
    const result = await gateway('probe-budget', '/api/hello', { method });
    assert.equal(result.response.status, 200, `${method} 探测应 200`);
    assert.equal(result.response.headers.get('cache-control'), 'no-store');
  }
  const after = readBudgetCounter(budgetAggregateId);
  assert.deepEqual(after, before, '探测不得改变预算已用额度');
  const blocked = await gateway('probe-budget', '/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(blocked.response.status, 429, `预算应拦截业务请求：${blocked.text}`);
});

test('AC-02：带凭据照常校验；其它方法、异常聚合维持现状', async () => {
  // 凭据错误：401 + WWW-Authenticate。
  for (const [label, headers] of [
    ['x-api-key', { 'x-api-key': 'wrong-token' }],
    ['authorization', { authorization: 'Bearer wrong-token' }],
    ['x-access-token', { 'x-access-token': 'wrong-token' }],
  ] satisfies Array<[string, Record<string, string>]>) {
    const result = await gateway('probe-on', '/api/hello', { headers });
    assert.equal(result.response.status, 401, `${label} 错误凭据应 401`);
    assert.equal(result.response.headers.get('www-authenticate'), 'Bearer');
  }
  const queryWrong = await gateway('probe-on', '/api/hello?token=wrong-token');
  assert.equal(queryWrong.response.status, 401);
  assert.equal(queryWrong.response.headers.get('www-authenticate'), 'Bearer');

  // 凭据正确：200，响应与无凭据一致。
  for (const [label, headers] of [
    ['x-api-key', { 'x-api-key': TOKEN }],
    ['authorization', { authorization: `Bearer ${TOKEN}` }],
    ['x-access-token', { 'x-access-token': TOKEN }],
  ] satisfies Array<[string, Record<string, string>]>) {
    const result = await gateway('probe-on', '/api/hello', { headers });
    assert.equal(result.response.status, 200, `${label} 正确凭据应 200`);
    assert.equal(result.response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(result.json, { ok: true });
  }
  const queryRight = await gateway('probe-on', `/api/hello?token=${TOKEN}`);
  assert.equal(queryRight.response.status, 200);
  assert.equal(queryRight.response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(queryRight.json, { ok: true });

  // 其它方法：不带密钥 401，带了正确密钥 404（不豁免）。
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const anonymous = await gateway('probe-on', '/api/hello', { method });
    assert.equal(anonymous.response.status, 401, `${method} 无密钥应 401`);
    const authorized = await gateway('probe-on', '/api/hello', {
      method,
      headers: { 'x-api-key': TOKEN },
    });
    assert.equal(authorized.response.status, 404, `${method} 带密钥应 404`);
  }

  // 异常聚合：带不带凭据都是 404。
  for (const slug of ['probe-off', 'probe-exp', 'probe-nokey', 'probe-missing']) {
    for (const method of ['HEAD', 'GET']) {
      const anonymous = await gateway(slug, '/api/hello', { method });
      assert.equal(anonymous.response.status, 404, `${slug} ${method} 无凭据应 404`);
      assert.equal(anonymous.response.headers.get('cache-control'), 'no-store');
      const authorized = await gateway(slug, '/api/hello', {
        method,
        headers: { 'x-api-key': TOKEN },
      });
      assert.equal(authorized.response.status, 404, `${slug} ${method} 带凭据应 404`);
      assert.equal(authorized.response.headers.get('cache-control'), 'no-store');
    }
  }
});

test('AC-03：豁免面只有规范化后恰为 /api/hello 的 HEAD/GET', async () => {
  const notExempt = ['/api/hello/x', '/api/hellox', '/API/HELLO', '/api'];
  for (const pathname of notExempt) {
    for (const method of ['HEAD', 'GET']) {
      const anonymous = await gateway('probe-on', pathname, { method });
      assert.equal(anonymous.response.status, 401, `${method} ${pathname} 无凭据应 401`);
      const authorized = await gateway('probe-on', pathname, {
        method,
        headers: { 'x-api-key': TOKEN },
      });
      assert.equal(authorized.response.status, 404, `${method} ${pathname} 带密钥应 404`);
    }
  }
  // OPTIONS 仍是 204。
  const preflight = await gateway('probe-on', '/api/hello', { method: 'OPTIONS' });
  assert.equal(preflight.response.status, 204);
});

function readStatsExcludedExpectation(startIso: string) {
  const database = openDb();
  try {
    const expected = database
      .prepare(
        `SELECT COUNT(*) AS requests,
                COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
                COALESCE(SUM(CASE WHEN kind = 'ai' THEN 1 ELSE 0 END), 0) AS ai_requests
           FROM access_logs
          WHERE created_at >= ? AND NOT (kind = 'ai' AND variant = '/api/hello')`,
      )
      .get(startIso);
    const countRows = (sql: string) => Number(database.prepare(sql).get()?.n);
    const kept = {
      modelPost: countRows(
        "SELECT COUNT(*) AS n FROM access_logs WHERE slug = 'probe-on' AND variant = '/v1/models' AND method = 'POST'",
      ),
      infoGet: countRows(
        "SELECT COUNT(*) AS n FROM access_logs WHERE slug = 'probe-on' AND kind = 'ai' AND variant = 'info' AND method = 'GET'",
      ),
      infoHead: countRows(
        "SELECT COUNT(*) AS n FROM access_logs WHERE slug = 'probe-on' AND kind = 'ai' AND variant = 'info' AND method = 'HEAD'",
      ),
      modelGet: countRows(
        "SELECT COUNT(*) AS n FROM access_logs WHERE slug = 'probe-on' AND kind = 'ai' AND variant = '/v1/models' AND method = 'GET'",
      ),
      modelHead: countRows(
        "SELECT COUNT(*) AS n FROM access_logs WHERE slug = 'probe-on' AND variant LIKE '/v1/models/%' AND method = 'HEAD'",
      ),
    };
    return { expected, kept };
  } finally {
    database.close();
  }
}

test('AC-05：流量与 AI 统计仅排除探活行，网关信息与 /v1/models 计入', async () => {
  // 产生 GET/HEAD 网关信息、/v1/models 列表与单模型行，以及 POST /v1/models 405 行；
  // 统计口径只排除 /api/hello，这些信息行均计入请求数（06-decision-01）。
  await gateway('probe-on', '', { method: 'GET' });
  await gateway('probe-on', '', { method: 'HEAD' });
  await gateway('probe-on', '/v1/models', { method: 'GET' });
  await gateway('probe-on', '/v1/models/probe-model', { method: 'HEAD' });
  await gateway('probe-on', '/v1/models', { method: 'POST' });
  await flushViaAdminApi();

  // 与 windowStart('7d', now, 0) 同口径：UTC 当天 0 点往前 6 天。
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - 6);
  const { expected, kept } = await waitForDbRows(
    () => readStatsExcludedExpectation(start.toISOString()),
    (value) =>
      ['modelPost', 'infoGet', 'infoHead', 'modelGet', 'modelHead'].every(
        (key) => value.kept[key as keyof typeof value.kept] >= 1,
      ),
  );
  assert.ok(kept.modelPost >= 1, 'POST /v1/models 405 行保留并计入统计');
  assert.ok(kept.infoGet >= 1, 'GET 网关信息行保留并计入统计');
  assert.ok(kept.infoHead >= 1, 'HEAD 网关信息行保留并计入统计');
  assert.ok(kept.modelGet >= 1, 'GET /v1/models 列表行保留并计入统计');
  assert.ok(kept.modelHead >= 1, 'HEAD /v1/models 单模型行保留并计入统计');

  assert.ok(expected);
  const result = await api('/api/v1/stats/traffic?range=7d');
  assert.equal(result.response.status, 200, result.text);
  assert.equal(result.json.data.totals.requests, Number(expected.requests));
  assert.equal(result.json.data.totals.errors, Number(expected.errors));
  assert.equal(result.json.data.totals.aiRequests, Number(expected.ai_requests));
  assert.equal(result.json.data.ai.requests, Number(expected.ai_requests));
});

test('AC-04：探测行照记访问日志，字段口径不变', async () => {
  const anonymous = await gateway('probe-on', '/api/hello');
  const authorized = await gateway('probe-on', '/api/hello', {
    headers: { 'x-api-key': TOKEN },
  });
  assert.equal(anonymous.response.status, 200);
  assert.equal(authorized.response.status, 200);
  await flushViaAdminApi();

  const anonymousId = anonymous.response.headers.get('request-id');
  const authorizedId = authorized.response.headers.get('request-id');
  const rows = await waitForDbRows(
    () => readProbeRows('probe-on'),
    (value) => {
      const ids = new Set(value.map((row) => JSON.parse(row.detail).request_id));
      return ids.has(anonymousId) && ids.has(authorizedId);
    },
  );
  const byRequestId = new Map(rows.map((row) => [JSON.parse(row.detail).request_id, row]));
  for (const response of [anonymous.response, authorized.response]) {
    const row = byRequestId.get(response.headers.get('request-id'));
    assert.ok(row, '探测行必须落库');
    assert.equal(row.kind, 'ai');
    assert.equal(row.target_type, 'aggregate');
    assert.equal(row.target_name, 'Probe On');
    assert.equal(row.slug, 'probe-on');
    assert.equal(row.variant, '/api/hello');
    assert.equal(row.path, '/ai/probe-on/api/hello');
    assert.equal(row.status, 200);
    assert.equal(row.input_tokens, 0);
    assert.equal(row.output_tokens, 0);
  }
  // AC-02 发出的错误凭据探测仍记 401 行。
  assert.ok(
    rows.some((row) => row.status === 401),
    '错误凭据的探测行仍是 401',
  );
});
