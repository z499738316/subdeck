/*
 * 密钥级预算执行/告警/周期/边界/重启/轮换测试（AC-11/AC-12 网关侧）。
 * 本地假上游 + 注入时钟/通知 sink + 临时 DATA_DIR；通过 SQL 直接设置 budget_json。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { createAccessAdmission, quotaError } from '../src/modules/b5a/gateway/quota.js';
import { createBudgetGuard } from '../src/modules/ai-gateway/usage/budget-factory.js';
import {
  closeB5a,
  createB5aApp,
  createLoopbackFetch,
  makeTempDir,
  registerSeedSecretKey,
  seedAiAggregate,
  seedAiResource,
  seedUpstreamKey,
  setupAdmin,
} from './helpers/b5a-app.ts';
import { flushAppAccessLogs } from './helpers/access-log-flush.ts';
import type { PlatformDatabase } from '../src/types/db.js';
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type TestJson = any;

const TOKEN_A = 'kb-token-alpha-0001';
const SLUG = 'keybudget-agg';
const AGG_NAME = 'Key预算聚合';

type InjectResult = { statusCode: number; payload: string; headers: Record<string, unknown> };
type AdminCall = (
  method: string,
  url: string,
  body?: unknown,
) => Promise<{ response: InjectResult; json: TestJson; payload: string }>;
type GatewayCall = (
  path: string,
  options?: { token?: string; method?: string; body?: unknown; headers?: Record<string, string> },
) => Promise<{ response: Response; text: string; json: TestJson }>;
type BudgetInput = {
  enabled?: boolean;
  dailyTokens?: number | null;
  monthlyTokens?: number | null;
  dailyCost?: number | null;
  monthlyCost?: number | null;
  softPercent?: number;
  hardAction?: 'reject' | 'warn';
};
type SetupOptions = {
  clock?: () => number;
  aggregateBudget?: BudgetInput | null;
  tokens?: number;
  keyQuota?: Record<string, unknown> | null;
};

function fullBudget(input: BudgetInput) {
  return {
    enabled: input.enabled ?? true,
    dailyTokens: input.dailyTokens ?? null,
    monthlyTokens: input.monthlyTokens ?? null,
    dailyCost: input.dailyCost ?? null,
    monthlyCost: input.monthlyCost ?? null,
    softPercent: input.softPercent ?? 80,
    hardAction: input.hardAction ?? 'reject',
  };
}

function sendJson(res: http.ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
}

function listen(server: http.Server) {
  return new Promise<number>((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
  });
}

function makeHandler(state: { calls: number; tokens: number }) {
  return (req: http.IncomingMessage, res: http.ServerResponse) => {
    req.resume();
    req.on('end', () => {
      state.calls += 1;
      if (req.url?.includes('count_tokens')) {
        sendJson(res, 200, { input_tokens: 10 });
        return;
      }
      if (req.url === '/v1/messages') {
        sendJson(res, 200, {
          id: 'msg_kb',
          type: 'message',
          role: 'assistant',
          model: 'kb-up-model',
          content: [{ type: 'text', text: 'ok' }],
          stop_reason: 'end_turn',
          usage: {
            input_tokens: Math.floor(state.tokens / 2),
            output_tokens: Math.ceil(state.tokens / 2),
          },
        });
        return;
      }
      sendJson(res, 200, {
        id: 'chatcmpl-kb',
        object: 'chat.completion',
        model: 'kb-up-model',
        choices: [
          { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
        ],
        usage: {
          prompt_tokens: Math.floor(state.tokens / 2),
          completion_tokens: Math.ceil(state.tokens / 2),
        },
      });
    });
  };
}

function modelRowSpec() {
  return {
    model: 'kb-up-model',
    mappings: ['kb-model'],
    enabled: true,
    weight: 10,
    type: 'chat',
    typeConfig: {},
    limits: {},
    endpoints: [
      { name: 'openai', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
      { name: 'messages', type: 'anthropic', path: '/v1/messages', method: 'POST' },
    ],
  };
}

function seedWorld(
  env: { db: PlatformDatabase; key: Buffer },
  port: number,
  budget: BudgetInput | null,
) {
  const resourceId = seedAiResource(env.db, {
    slug: 'keybudget-res',
    name: 'Key预算资源',
    model: 'kb-up-model',
    protocol: 'openai',
    baseUrl: `http://127.0.0.1:${port}`,
    models: [modelRowSpec()],
  } as never);
  seedUpstreamKey(env.db, env.key, resourceId, { key: 'sk-kb-upstream-secret', name: 'kb-up' });
  return seedAiAggregate(env.db, {
    slug: SLUG,
    name: AGG_NAME,
    token: TOKEN_A,
    budget: budget ? fullBudget(budget) : null,
    targets: [
      {
        resourceId,
        model: 'kb-up-model',
        mapping: 'kb-model',
        type: 'chat',
        priority: 10,
        weight: 10,
      },
    ],
  } as never);
}

function makeAdmin(context: { app: TestJson; cookie: string }): AdminCall {
  return async (method, url, body) => {
    const response = await context.app.inject({
      method,
      url,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        cookie: context.cookie,
      },
      payload: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      response,
      payload: response.payload,
      json: response.payload ? JSON.parse(response.payload) : null,
    };
  };
}

function makeCall(base: string): GatewayCall {
  return async (pathname, { token = TOKEN_A, method = 'POST', body, headers = {} } = {}) => {
    const finalHeaders: Record<string, string> = { ...headers };
    if (token) finalHeaders['x-api-key'] = token;
    if (body !== undefined) finalHeaders['content-type'] = 'application/json';
    const response = await fetch(`${base}/ai/${SLUG}${pathname}`, {
      method,
      headers: finalHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let json: TestJson = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* 非 JSON */
    }
    return { response, text, json };
  };
}

async function defaultKeyOf(admin: AdminCall, aggregateId: number) {
  const list = await admin('GET', `/api/v1/aggregates/${aggregateId}/keys`);
  assert.equal(list.response.statusCode, 200, list.payload);
  return list.json.data.find((item: { name?: string }) => item.name === '默认密钥');
}

function setKeyBudget(db: PlatformDatabase, keyId: number, budget: BudgetInput | null) {
  const text = budget ? JSON.stringify(fullBudget(budget)) : null;
  db.prepare('UPDATE aggregate_access_keys SET budget_json = ? WHERE id = ?').run(text, keyId);
}

function keyRow(db: PlatformDatabase, keyId: number) {
  return db
    .prepare('SELECT id, name, request_count, budget_json FROM aggregate_access_keys WHERE id = ?')
    .get(keyId) as
    { id: number; name: string; request_count: number; budget_json: string | null } | undefined;
}

function keyCounters(db: PlatformDatabase, keyId: number) {
  return db
    .prepare("SELECT * FROM ai_usage_counters WHERE scope_type = 'key' AND scope_id = ?")
    .all(keyId) as Array<Record<string, unknown>>;
}

function lastAiLog(context: { app: unknown; db: PlatformDatabase }) {
  // 有界队列（W1-2）：查库断言前显式 flush。
  flushAppAccessLogs(context.app);
  const row = context.db
    .prepare("SELECT status, detail FROM access_logs WHERE kind = 'ai' ORDER BY id DESC LIMIT 1")
    .get() as { status: number; detail: string } | undefined;
  assert.ok(row, '应写入访问日志');
  return { status: Number(row.status), detail: JSON.parse(row.detail) as Record<string, TestJson> };
}

function chatBody() {
  return { model: 'kb-model', messages: [{ role: 'user', content: 'hi' }] };
}

function messageBody() {
  return { model: 'kb-model', max_tokens: 32, messages: [{ role: 'user', content: 'hi' }] };
}

async function setup(t: TestContext, options: SetupOptions = {}) {
  const state = { calls: 0, tokens: options.tokens ?? 1100 };
  const clock = options.clock ?? (() => Date.parse('2026-01-01T00:00:00Z'));
  const upstream = http.createServer(makeHandler(state));
  const port = await listen(upstream);
  const loopback = createLoopbackFetch();
  const alerts: Array<Record<string, TestJson>> = [];
  const aggregateBudget = options.aggregateBudget ?? null;
  const context = await createB5aApp({
    withAdmin: true,
    b5aClock: () => clock(),
    b3bClock: () => clock(),
    fetchImpl: loopback.fetchImpl,
    notificationDelivery: (payload: unknown) => {
      alerts.push(payload as Record<string, TestJson>);
    },
    seed: (env: TestJson) => seedWorld(env, port, aggregateBudget),
  } as never);
  t.after(async () => {
    upstream.closeAllConnections?.();
    await closeB5a(context);
    await new Promise((resolve) => upstream.close(resolve));
  });
  const base = await context.listen();
  const admin = makeAdmin(context as never);
  const aggregateId = seedWorldId(context.db);
  const key = await defaultKeyOf(admin, aggregateId);
  if (options.keyQuota) {
    const res = await admin('PATCH', `/api/v1/aggregates/${aggregateId}/keys/${key.id}`, {
      quota: options.keyQuota,
    });
    assert.equal(res.response.statusCode, 200, res.payload);
  }
  return {
    context,
    db: context.db,
    call: makeCall(base),
    admin,
    aggregateId,
    key,
    alerts,
    state,
    clock,
  };
}

function seedWorldId(db: PlatformDatabase) {
  const row = db.prepare("SELECT id FROM aggregates WHERE slug = ? AND kind = 'ai'").get(SLUG) as
    { id: number } | undefined;
  assert.ok(row);
  return Number(row.id);
}

function budgetAlerts(alerts: Array<Record<string, TestJson>>) {
  return alerts.filter((item) => item.eventType === 'ai_budget_alert');
}

test('顺序：聚合预算先于密钥预算与配额；拒绝不消耗配额且仍写日志/请求计数', async (t) => {
  const h = await setup(t, {
    aggregateBudget: { enabled: true, dailyTokens: 0 },
    keyQuota: { enabled: true, rpm: 1, tpm: null, concurrency: null },
  });
  setKeyBudget(h.db, h.key.id, { enabled: true, dailyTokens: 1 });
  const res = await h.call('/v1/chat/completions', { body: chatBody() });
  assert.equal(res.response.status, 429, res.text);
  assert.equal(res.json.error.code, 'ai_budget_exceeded');
  assert.equal(res.json.error.budget.scope, 'aggregate');
  assert.equal(h.state.calls, 0, '聚合预算拒绝不触达上游');
  assert.equal(keyRow(h.db, h.key.id)?.request_count, 1);
  const log = lastAiLog(h.context);
  assert.equal(log.status, 429);
  assert.equal(log.detail.access_key_id, h.key.id);
  assert.equal(log.detail.access_key_mask, '****0001');
  assert.ok(log.detail.attribution);
});

test('密钥预算 reject：429 元数据/头/文案/信封、0 上游、不耗配额、不增用量、仍写日志', async (t) => {
  const h = await setup(t, {
    keyQuota: { enabled: true, rpm: 1, tpm: null, concurrency: null },
  });
  setKeyBudget(h.db, h.key.id, { enabled: true, dailyTokens: 0 });
  const res = await h.call('/v1/chat/completions', { body: chatBody() });
  assert.equal(res.response.status, 429, res.text);
  assert.equal(res.json.error.code, 'ai_budget_exceeded');
  assert.equal(res.json.error.type, 'rate_limit_error');
  const budget = res.json.error.budget;
  assert.equal(budget.scope, 'key');
  assert.equal(budget.scopeId, h.key.id);
  assert.equal(budget.period, 'day');
  assert.equal(budget.metric, 'tokens');
  assert.equal(budget.used, 0);
  assert.equal(budget.limit, 0);
  assert.ok(typeof budget.resetAt === 'string' && budget.resetAt.length > 0);
  const retryAfter = Number(res.response.headers.get('retry-after'));
  assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 86400);
  assert.equal(res.response.headers.get('x-budget-reset-at'), budget.resetAt);
  assert.equal(res.response.headers.get('access-control-allow-origin'), '*');
  assert.ok(res.response.headers.get('request-id'));
  assert.equal(res.response.headers.get('cache-control'), 'no-store');
  assert.ok(res.text.includes(AGG_NAME), '文案含聚合名');
  assert.ok(res.text.includes('默认密钥'), '文案含密钥名');
  assert.equal(res.text.includes(TOKEN_A), false, '文案不含密钥值');
  assert.equal(h.state.calls, 0, '密钥预算拒绝不触达上游');
  assert.equal(
    (h.context.app as TestJson).services.b5a.quotaState.snapshot(h.key.id),
    null,
    '未消耗配额',
  );
  const counters = keyCounters(h.db, h.key.id);
  const totalRequests = counters.reduce((sum, row) => sum + Number(row.requests || 0), 0);
  const totalTokens = counters.reduce(
    (sum, row) => sum + Number(row.tokens_in || 0) + Number(row.tokens_out || 0),
    0,
  );
  assert.equal(totalRequests, 0);
  assert.equal(totalTokens, 0);
  assert.equal(keyRow(h.db, h.key.id)?.request_count, 1);
  const log = lastAiLog(h.context);
  assert.equal(log.status, 429);
  assert.equal(log.detail.access_key_id, h.key.id);
  assert.equal(log.detail.access_key_name, '默认密钥');
  assert.equal(log.detail.access_key_mask, '****0001');
  assert.equal(log.detail.attribution.f[1], 'gateway_budget');
  assert.deepEqual(log.detail.attribution.c, []);
  assert.deepEqual(log.detail.attribution.a, []);
  setKeyBudget(h.db, h.key.id, null);
  const after = await h.call('/v1/chat/completions', { body: chatBody() });
  assert.equal(after.response.status, 200, after.text);
  assert.equal(h.state.calls, 1, '拒绝未消耗 RPM 配额');
});

test('密钥配额关闭时密钥预算仍生效；warn 继续请求、硬告警每周期仅一次且无密钥值', async (t) => {
  const h = await setup(t);
  assert.equal(h.key.quota.enabled, false);
  setKeyBudget(h.db, h.key.id, { enabled: true, dailyTokens: 0, hardAction: 'warn' });
  const first = await h.call('/v1/messages', {
    body: messageBody(),
    headers: { 'anthropic-version': '2023-06-01' },
  });
  assert.equal(first.response.status, 200, first.text);
  assert.equal(h.state.calls, 1);
  const alerts = budgetAlerts(h.alerts);
  assert.equal(alerts.length, 1);
  const alert = alerts[0];
  assert.ok(String(alert.eventKey).includes(`:key:${h.key.id}:day:`));
  assert.ok(String(alert.eventKey).endsWith(':hard'));
  assert.ok(String(alert.title).includes(AGG_NAME) || String(alert.message).includes(AGG_NAME));
  assert.ok(String(alert.message).includes('默认密钥'));
  assert.equal(JSON.stringify(alert).includes(TOKEN_A), false);
  const second = await h.call('/v1/chat/completions', { body: chatBody() });
  assert.equal(second.response.status, 200, second.text);
  assert.equal(h.state.calls, 2);
  assert.equal(budgetAlerts(h.alerts).length, 1, '同周期硬告警只发一次');
  const counters = keyCounters(h.db, h.key.id);
  assert.ok(counters.length >= 1);
  setKeyBudget(h.db, h.key.id, { enabled: true, dailyTokens: 1 });
  const blocked = await h.call('/v1/chat/completions', { body: chatBody() });
  assert.equal(blocked.response.status, 429, blocked.text);
  assert.equal(blocked.json.error.code, 'ai_budget_exceeded');
  assert.equal(blocked.json.error.budget.scope, 'key');
  assert.equal(h.state.calls, 2);
});

test('软/硬阈值告警按周期按级别去重；超限后拒绝不增加用量', async (t) => {
  const h = await setup(t, { tokens: 600 });
  setKeyBudget(h.db, h.key.id, {
    enabled: true,
    dailyTokens: 1000,
    softPercent: 50,
    hardAction: 'reject',
  });
  const first = await h.call('/v1/chat/completions', { body: chatBody() });
  assert.equal(first.response.status, 200, first.text);
  assert.equal(budgetAlerts(h.alerts).length, 1);
  assert.ok(String(budgetAlerts(h.alerts)[0].eventKey).endsWith(':soft'));
  const second = await h.call('/v1/chat/completions', { body: chatBody() });
  assert.equal(second.response.status, 200, second.text);
  const alerts = budgetAlerts(h.alerts);
  assert.equal(alerts.length, 2);
  assert.ok(String(alerts[1].eventKey).endsWith(':hard'));
  assert.ok(String(alerts[0].eventKey).includes(`:key:${h.key.id}:day:`));
  const third = await h.call('/v1/chat/completions', { body: chatBody() });
  assert.equal(third.response.status, 429, third.text);
  assert.equal(budgetAlerts(h.alerts).length, 2, '硬告警不重复');
  assert.equal(h.state.calls, 2);
  const counters = keyCounters(h.db, h.key.id);
  const dayRow = counters.find((row) => row.period_type === 'day');
  assert.ok(dayRow);
  assert.equal(Number(dayRow.requests), 2);
  assert.equal(Number(dayRow.tokens_in) + Number(dayRow.tokens_out), 1200);
});

test('全局预算执行关闭：不拦截不告警但计数继续；开启后立即恢复', async (t) => {
  const h = await setup(t);
  setKeyBudget(h.db, h.key.id, { enabled: true, dailyTokens: 0 });
  const off = await h.admin('PUT', '/api/v1/settings', { aiBudgetEnforcement: false });
  assert.equal(off.response.statusCode, 200, off.payload);
  const first = await h.call('/v1/chat/completions', { body: chatBody() });
  assert.equal(first.response.status, 200, first.text);
  assert.equal(h.state.calls, 1);
  assert.equal(budgetAlerts(h.alerts).length, 0, '关闭时不告警');
  const second = await h.call('/v1/chat/completions', { body: chatBody() });
  assert.equal(second.response.status, 200, second.text);
  const dayRow = keyCounters(h.db, h.key.id).find((row) => row.period_type === 'day');
  assert.ok(dayRow && Number(dayRow.requests) === 2);
  const on = await h.admin('PUT', '/api/v1/settings', { aiBudgetEnforcement: true });
  assert.equal(on.response.statusCode, 200, on.payload);
  const blocked = await h.call('/v1/chat/completions', { body: chatBody() });
  assert.equal(blocked.response.status, 429, blocked.text);
  assert.equal(blocked.json.error.code, 'ai_budget_exceeded');
  assert.equal(h.state.calls, 2);
  assert.equal(budgetAlerts(h.alerts).length, 1, '开启后立即恢复硬告警');
});

test('北京时间自然日边界重置密钥预算计数与拦截', async (t) => {
  let now = Date.parse('2026-01-15T15:59:59Z'); // 北京 2026-01-15 23:59:59
  const h = await setup(t, { clock: () => now });
  setKeyBudget(h.db, h.key.id, { enabled: true, dailyTokens: 1 });
  assert.equal((await h.call('/v1/chat/completions', { body: chatBody() })).response.status, 200);
  assert.equal((await h.call('/v1/chat/completions', { body: chatBody() })).response.status, 429);
  now += 1000;
  assert.equal(
    (await h.call('/v1/chat/completions', { body: chatBody() })).response.status,
    200,
    '北京时间跨日后重置',
  );
  const days = keyCounters(h.db, h.key.id)
    .filter((row) => row.period_type === 'day')
    .map((row) => String(row.period_key))
    .sort();
  assert.deepEqual(days, ['2026-01-15', '2026-01-16']);
});

test('北京时间自然月边界重置密钥预算计数与拦截', async (t) => {
  let now = Date.parse('2026-01-31T15:59:59Z'); // 北京 2026-01-31 23:59:59
  const h = await setup(t, { clock: () => now });
  setKeyBudget(h.db, h.key.id, { enabled: true, monthlyTokens: 1 });
  assert.equal((await h.call('/v1/chat/completions', { body: chatBody() })).response.status, 200);
  assert.equal((await h.call('/v1/chat/completions', { body: chatBody() })).response.status, 429);
  now += 1000; // 北京 2026-02-01 00:00:00
  assert.equal(
    (await h.call('/v1/chat/completions', { body: chatBody() })).response.status,
    200,
    '北京时间跨月后重置',
  );
  const months = keyCounters(h.db, h.key.id)
    .filter((row) => row.period_type === 'month')
    .map((row) => String(row.period_key))
    .sort();
  assert.deepEqual(months, ['2026-01', '2026-02']);
});

test('周期中途启用密钥限额：启用前同周期用量不计入，从启用后请求从 0 累计', async (t) => {
  const h = await setup(t, { tokens: 600 });
  for (let index = 0; index < 2; index += 1) {
    assert.equal((await h.call('/v1/chat/completions', { body: chatBody() })).response.status, 200);
  }
  const beforeDay = keyCounters(h.db, h.key.id).find((row) => row.period_type === 'day');
  assert.equal(Number(beforeDay?.requests), 2);
  setKeyBudget(h.db, h.key.id, { enabled: true, dailyTokens: 1 });
  const first = await h.call('/v1/chat/completions', { body: chatBody() });
  assert.equal(first.response.status, 200, first.text);
  const second = await h.call('/v1/chat/completions', { body: chatBody() });
  assert.equal(second.response.status, 429, second.text);
  const day = keyCounters(h.db, h.key.id).find((row) => row.period_type === 'day');
  assert.equal(Number(day?.requests), 1, '仅统计启用后请求');
  assert.equal(Number(day?.tokens_in) + Number(day?.tokens_out), 600);
  const marker = h.db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(`ai_key_budget_active_${h.key.id}`) as { value?: string } | undefined;
  assert.equal(marker?.value, '1');
});

test('关闭后重新启用密钥限额：同周期重新从 0 累计判定', async (t) => {
  const h = await setup(t, { tokens: 600 });
  setKeyBudget(h.db, h.key.id, { enabled: false, dailyTokens: 1 });
  assert.equal((await h.call('/v1/chat/completions', { body: chatBody() })).response.status, 200);
  setKeyBudget(h.db, h.key.id, { enabled: true, dailyTokens: 1 });
  const first = await h.call('/v1/chat/completions', { body: chatBody() });
  assert.equal(first.response.status, 200, first.text);
  const second = await h.call('/v1/chat/completions', { body: chatBody() });
  assert.equal(second.response.status, 429, second.text);
  const day = keyCounters(h.db, h.key.id).find((row) => row.period_type === 'day');
  assert.equal(Number(day?.requests), 1);
  assert.equal(Number(day?.tokens_in) + Number(day?.tokens_out), 600);
});

test('count_tokens 受密钥预算拦截且不触达上游', async (t) => {
  const h = await setup(t);
  setKeyBudget(h.db, h.key.id, { enabled: true, dailyTokens: 0 });
  const res = await h.call('/v1/messages/count_tokens', {
    body: messageBody(),
    headers: { 'anthropic-version': '2023-06-01' },
  });
  assert.equal(res.response.status, 429, res.text);
  assert.equal(res.json.error.code, 'ai_budget_exceeded');
  assert.equal(res.json.error.budget.scope, 'key');
  assert.equal(h.state.calls, 0);
  const log = lastAiLog(h.context);
  assert.equal(log.status, 429);
  assert.equal(log.detail.attribution.f[1], 'gateway_budget');
  assert.equal(log.detail.attribution.ct, 0);
});

test('并发/在途请求可小幅越过限额且不中断已发上游请求', async (t) => {
  let release: () => void = () => {};
  const gate = { promise: new Promise<void>((resolve) => (release = resolve)) };
  const state = { calls: 0, tokens: 600 };
  const upstream = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      state.calls += 1;
      gate.promise.then(() => {
        sendJson(res, 200, {
          id: 'chatcmpl-kb',
          object: 'chat.completion',
          model: 'kb-up-model',
          choices: [
            { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 300, completion_tokens: 300 },
        });
      });
    });
  });
  const port = await listen(upstream);
  const context = await createB5aApp({
    withAdmin: true,
    fetchImpl: createLoopbackFetch().fetchImpl,
    seed: (env: TestJson) => seedWorld(env, port, null),
  } as never);
  t.after(async () => {
    upstream.closeAllConnections?.();
    await closeB5a(context);
    await new Promise((resolve) => upstream.close(resolve));
  });
  const base = await context.listen();
  const admin = makeAdmin(context as never);
  const aggregateId = seedWorldId(context.db);
  const key = await defaultKeyOf(admin, aggregateId);
  setKeyBudget(context.db, key.id, { enabled: true, dailyTokens: 1000 });
  const call = makeCall(base);
  const first = call('/v1/chat/completions', { body: chatBody() });
  const second = call('/v1/chat/completions', { body: chatBody() });
  await new Promise((resolve) => setTimeout(resolve, 30));
  release();
  const results = await Promise.all([first, second]);
  assert.deepEqual(
    results.map((item) => item.response.status),
    [200, 200],
    '在途请求不中断',
  );
  const third = await call('/v1/chat/completions', { body: chatBody() });
  assert.equal(third.response.status, 429, third.text);
  assert.equal(state.calls, 2);
  const dayRow = keyCounters(context.db, key.id).find((row) => row.period_type === 'day');
  assert.equal(Number(dayRow?.requests), 2);
  assert.equal(Number(dayRow?.tokens_in) + Number(dayRow?.tokens_out), 1200);
});

test('费用未知不计入费用限额：用量记录 cost=0 与 cost_unknown', async (t) => {
  const h = await setup(t, { tokens: 600 });
  setKeyBudget(h.db, h.key.id, { enabled: true, dailyCost: 0.5 });
  for (let index = 0; index < 2; index += 1) {
    const res = await h.call('/v1/chat/completions', { body: chatBody() });
    assert.equal(res.response.status, 200, res.text);
  }
  const dayRow = keyCounters(h.db, h.key.id).find((row) => row.period_type === 'day');
  assert.ok(dayRow);
  assert.equal(Number(dayRow.cost), 0);
  assert.ok(Number(dayRow.cost_unknown) >= 1);
  assert.equal(Number(dayRow.requests), 2);
});

test('轮换/停用保留 id 与计数；删除后新密钥新 id 从零开始', async (t) => {
  const h = await setup(t);
  setKeyBudget(h.db, h.key.id, { enabled: true, dailyTokens: 1 });
  assert.equal((await h.call('/v1/chat/completions', { body: chatBody() })).response.status, 200);
  assert.equal((await h.call('/v1/chat/completions', { body: chatBody() })).response.status, 429);
  const rotated = (
    await h.admin('POST', `/api/v1/aggregates/${h.aggregateId}/keys/${h.key.id}/rotate`, {})
  ).json.data;
  assert.equal(rotated.key.id, h.key.id);
  const afterRotate = await h.call('/v1/chat/completions', {
    token: rotated.secret,
    body: chatBody(),
  });
  assert.equal(afterRotate.response.status, 429, '轮换保留限额计数');
  assert.ok(Number(keyRow(h.db, h.key.id)?.request_count) >= 3);
  const enabledUrl = `/api/v1/aggregates/${h.aggregateId}/keys/${h.key.id}/enabled`;
  await h.admin('PATCH', enabledUrl, { enabled: false });
  const disabled = await h.call('/v1/chat/completions', {
    token: rotated.secret,
    body: chatBody(),
  });
  assert.equal(disabled.response.status, 401, disabled.text);
  await h.admin('PATCH', enabledUrl, { enabled: true });
  assert.equal(
    (await h.call('/v1/chat/completions', { token: rotated.secret, body: chatBody() })).response
      .status,
    429,
    '停用/启用保留计数',
  );
  await h.admin('DELETE', `/api/v1/aggregates/${h.aggregateId}/keys/${h.key.id}`);
  const fresh = (
    await h.admin('POST', `/api/v1/aggregates/${h.aggregateId}/keys`, { name: '新密钥' })
  ).json.data;
  assert.ok(fresh.key.id > h.key.id, '新密钥分配新 id');
  setKeyBudget(h.db, fresh.key.id, { enabled: true, dailyTokens: 1 });
  const freshFirst = await h.call('/v1/chat/completions', {
    token: fresh.secret,
    body: chatBody(),
  });
  assert.equal(freshFirst.response.status, 200, '删除后新密钥从零开始');
  assert.ok(keyCounters(h.db, h.key.id).length >= 1, '旧密钥计数保留');
  assert.equal(
    (await h.call('/v1/chat/completions', { token: fresh.secret, body: chatBody() })).response
      .status,
    429,
  );
});

test('重启保留配置与计数并继续拦截（同一 DATA_DIR 重建 app）', async (t) => {
  const dir = makeTempDir('subdeck-kb-restart-');
  const key = generateSecretKey(path.join(dir, 'secret.key'));
  const state = { calls: 0, tokens: 1100 };
  const upstream = http.createServer(makeHandler(state));
  const port = await listen(upstream);
  t.after(async () => {
    upstream.closeAllConnections?.();
    await new Promise((resolve) => upstream.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const first = initDb({ dataDir: dir });
  registerSeedSecretKey(first.db, key);
  const aggregateId = seedWorld({ db: first.db, key }, port, null);
  const appOptions = {
    dataDir: dir,
    fetchImpl: createLoopbackFetch().fetchImpl,
    b5aClock: () => Date.parse('2026-01-01T00:00:00Z'),
  };
  const app1 = (await buildApp({ db: first.db, ...appOptions })) as TestJson;
  const admin = await setupAdmin(app1);
  const keys = await app1.inject({
    method: 'GET',
    url: `/api/v1/aggregates/${aggregateId}/keys`,
    headers: { cookie: admin.cookie },
  });
  const keyId = Number(JSON.parse(keys.payload).data[0].id);
  setKeyBudget(first.db, keyId, { enabled: true, dailyTokens: 1 });
  await app1.close();
  first.db.close();
  const second = initDb({ dataDir: dir });
  t.after(() => second.db.close());
  const app2 = (await buildApp({ db: second.db, ...appOptions })) as TestJson;
  t.after(() => app2.close());
  const post = () =>
    app2.inject({
      method: 'POST',
      url: `/ai/${SLUG}/v1/chat/completions`,
      headers: { 'x-api-key': TOKEN_A, 'content-type': 'application/json' },
      payload: JSON.stringify(chatBody()),
    });
  const allowed = await post();
  assert.equal(allowed.statusCode, 200, allowed.payload);
  const blocked = await post();
  assert.equal(blocked.statusCode, 429, blocked.payload);
  assert.equal(JSON.parse(blocked.payload).error.budget.scope, 'key');
  const rows = second.db
    .prepare(
      "SELECT requests FROM ai_usage_counters WHERE scope_type='key' AND scope_id=? AND period_type='day'",
    )
    .all(keyId) as Array<{ requests: number }>;
  assert.ok(rows.length >= 1 && Number(rows[0].requests) === 1, '重启后计数保留');
});

test('DB/预算读取异常 fail-open 单测：仅记录安全字段并继续请求', () => {
  const logs: Array<Record<string, unknown>> = [];
  const guard = createBudgetGuard({
    logger: {
      warn: (message: string, meta?: Record<string, unknown>) => {
        logs.push({ message, meta });
      },
    },
  });
  const result = guard({ aggregateId: 3, keyId: 9, name: '聚合 · 密钥' }, () => {
    throw Object.assign(new Error('secret-path-/data/x.db'), { code: 'SQLITE_BUSY' });
  });
  assert.equal(result, null);
  assert.equal(logs.length, 1);
  const meta = logs[0].meta as Record<string, unknown>;
  assert.deepEqual(Object.keys(meta).sort(), ['aggregateId', 'code', 'keyId', 'name']);
  assert.equal(meta.code, 'SQLITE_BUSY');
  assert.equal(JSON.stringify(logs).includes('secret-path'), false);

  let quotaChecked = false;
  const enforce = createAccessAdmission({ guard });
  const decision = enforce({
    aggregate: { id: 3, name: AGG_NAME, config: {} },
    accessKey: {
      id: 9,
      name: '密钥名',
      quota: { enabled: true, rpm: 1, tpm: null, concurrency: null },
    },
    quotaTokenRoute: true,
    quotaState: {
      forget() {},
      checkAndAcquire() {
        quotaChecked = true;
        return { ok: true, slot: null };
      },
      release() {},
    } as never,
    runtime: {
      now: () => 1000,
      checkBudgetScope: () => null,
      budgetHttpError: () => quotaError('ai_budget_exceeded', 1),
      readAccessKeyBudget: () => {
        throw Object.assign(new Error('db read failed'), { code: 'SQLITE_ERROR' });
      },
    },
    res: { once() {} },
  });
  assert.equal(decision, null, '读取异常放行并继续配额判定');
  assert.equal(quotaChecked, true);
  assert.equal(logs.length, 2);
  assert.equal((logs[1].meta as Record<string, unknown>).keyId, 9);
  assert.equal(quotaError('ai_rpm_exceeded', 5).status, 429);
});

function budgetMarker(db: PlatformDatabase, keyId: number) {
  return (
    db.prepare('SELECT value FROM settings WHERE key = ?').get(`ai_key_budget_active_${keyId}`) as
      { value?: string } | undefined
  )?.value;
}

test('停用后在无请求间隔重新启用：显式重置当前周期计数', async (t) => {
  const h = await setup(t, { tokens: 600 });
  assert.equal((await h.call('/v1/chat/completions', { body: chatBody() })).response.status, 200);
  const url = `/api/v1/aggregates/${h.aggregateId}/keys/${h.key.id}`;
  const enabled = await h.admin('PATCH', url, {
    budget: fullBudget({ enabled: true, dailyTokens: 10 }),
  });
  assert.equal(enabled.response.statusCode, 200, enabled.payload);
  assert.equal(budgetMarker(h.db, h.key.id), '1');
  assert.equal((await h.call('/v1/chat/completions', { body: chatBody() })).response.status, 200);
  assert.equal((await h.call('/v1/chat/completions', { body: chatBody() })).response.status, 429);

  const disabled = await h.admin('PATCH', url, {
    budget: fullBudget({ enabled: false, dailyTokens: 10 }),
  });
  assert.equal(disabled.response.statusCode, 200, disabled.payload);
  assert.equal(budgetMarker(h.db, h.key.id), '0');
  const reenabled = await h.admin('PATCH', url, {
    budget: fullBudget({ enabled: true, dailyTokens: 10 }),
  });
  assert.equal(reenabled.response.statusCode, 200, reenabled.payload);
  assert.equal(budgetMarker(h.db, h.key.id), '1');
  const after = await h.call('/v1/chat/completions', { body: chatBody() });
  assert.equal(after.response.status, 200, after.text);
  const day = keyCounters(h.db, h.key.id).find((row) => row.period_type === 'day');
  assert.equal(Number(day?.requests), 1);
  assert.equal(Number(day?.tokens_in) + Number(day?.tokens_out), 600);
  assert.equal((await h.call('/v1/chat/completions', { body: chatBody() })).response.status, 429);
});

test('清空后无请求间隔重新启用：显式重置当前周期计数', async (t) => {
  const h = await setup(t, { tokens: 600 });
  const url = `/api/v1/aggregates/${h.aggregateId}/keys/${h.key.id}`;
  const enabled = await h.admin('PATCH', url, {
    budget: fullBudget({ enabled: true, dailyTokens: 10 }),
  });
  assert.equal(enabled.response.statusCode, 200, enabled.payload);
  assert.equal((await h.call('/v1/chat/completions', { body: chatBody() })).response.status, 200);
  assert.equal((await h.call('/v1/chat/completions', { body: chatBody() })).response.status, 429);
  const cleared = await h.admin('PATCH', url, { budget: null });
  assert.equal(cleared.response.statusCode, 200, cleared.payload);
  assert.equal(cleared.json.data.key.budget, null);
  assert.equal(budgetMarker(h.db, h.key.id), '0');
  const reenabled = await h.admin('PATCH', url, {
    budget: fullBudget({ enabled: true, dailyTokens: 10 }),
  });
  assert.equal(reenabled.response.statusCode, 200, reenabled.payload);
  assert.equal(budgetMarker(h.db, h.key.id), '1');
  const after = await h.call('/v1/chat/completions', { body: chatBody() });
  assert.equal(after.response.status, 200, after.text);
  const day = keyCounters(h.db, h.key.id).find((row) => row.period_type === 'day');
  assert.equal(Number(day?.requests), 1);
  assert.equal(Number(day?.tokens_in) + Number(day?.tokens_out), 600);
});

test('删除密钥清理限额启用标记', async (t) => {
  const h = await setup(t);
  const url = `/api/v1/aggregates/${h.aggregateId}/keys/${h.key.id}`;
  const enabled = await h.admin('PATCH', url, {
    budget: fullBudget({ enabled: true, dailyTokens: 10 }),
  });
  assert.equal(enabled.response.statusCode, 200, enabled.payload);
  assert.equal(budgetMarker(h.db, h.key.id), '1');
  const removed = await h.admin('DELETE', url);
  assert.equal(removed.response.statusCode, 204, removed.payload);
  assert.equal(budgetMarker(h.db, h.key.id), undefined);
});
