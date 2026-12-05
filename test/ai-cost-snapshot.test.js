/*
 * AI-3 费用定格：写路径测试。
 *
 * 前半段（就地）直接调 recordGatewayUsage / estimateRequestCost，覆盖四种计费方式、
 * 三态归一、写入失败与单次上限；后半段起临时 server.js + 桩上游，覆盖真实 HTTP
 * 入口的 AC1-2 / AC2 / AC3-4 / AC8。全部临时 DATA_DIR、t3- 前缀、本地回环。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import { generateSecretKey } from '../src/platform/crypto.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const unitDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-cost-unit-'));
process.env.DATA_DIR = unitDataDir;
process.env.SUB_DECK_STATS_CACHE = '0';

const { db, insertResource } = await import('../src/db.js');
const { normalizeResourceInput } = await import('../src/resources.js');
const { recordGatewayUsage, applyAiUsage } =
  await import('../src/modules/ai-gateway/public/usage-context.js');
const { estimateRequestCost } = await import('../src/modules/ai-gateway/usage/estimate.js');
const { flushAccessLogs, getTrafficStats, recordAccessLog } = await import('../src/logs.js');

const COST_KEYS = ['cost', 'cost_mode', 'cost_tier', 'cost_unknown', 'cost_unbilled'];
const MODES = new Set(['usage', 'per_request', 'per_unit', 'expression']);

function makeResource(
  slug,
  pricing,
  {
    modelType = 'chat',
    model = `${slug}-model`,
    endpointType = 'openai',
    endpointPath = '/v1/chat/completions',
  } = {},
) {
  const normalized = normalizeResourceInput({
    name: `t3 ${slug}`,
    slug,
    kind: 'ai_model',
    ai: {
      modelType,
      endpoints: [{ type: endpointType, path: endpointPath, method: 'POST' }],
      baseUrl: 'https://api.example.test',
      model,
      auth: 'none',
      ...(pricing === undefined ? {} : { pricing }),
    },
  });
  assert.deepEqual(normalized.errors, []);
  return insertResource(normalized.value);
}

function rowFor(pricing, model = 't3-row-model') {
  return { model, mappings: [model], enabled: true, type: '', endpoints: [], pricing };
}

function resetUnit() {
  db.exec('DELETE FROM ai_usage_counters; DELETE FROM access_logs; DELETE FROM resources;');
}

function captureUsage({ resource, row, usage, path: rowPath = '/v1/chat/completions' }) {
  const captured = [];
  const fakeRes = {};
  recordGatewayUsage({
    aggregate: { id: 9001, name: 't3 聚合' },
    upstreamInfo: { resource, protocol: 'openai', model: row?.model || 't3-row-model', row },
    usage,
    path: rowPath,
    res: fakeRes,
    setAccessContext: (res, context) => captured.push(context),
  });
  return captured.length ? captured[0].detail : null;
}

function countersFor(resourceId) {
  db.prepare("DELETE FROM ai_usage_counters WHERE period_type <> 'day'").run();
  const model = db
    .prepare(
      `SELECT cost, cost_unknown, billable_requests FROM ai_usage_counters
        WHERE scope_type = 'model' AND scope_id = ? AND period_type = 'day'`,
    )
    .get(resourceId);
  const aggregate = db
    .prepare(
      `SELECT cost, cost_unknown, billable_requests FROM ai_usage_counters
        WHERE scope_type = 'aggregate' AND scope_id = 9001 AND period_type = 'day'`,
    )
    .get();
  return {
    model: {
      cost: Number(model?.cost) || 0,
      unknown: Number(model?.cost_unknown) || 0,
      billable: Number(model?.billable_requests) || 0,
    },
    aggregate: {
      cost: Number(aggregate?.cost) || 0,
      unknown: Number(aggregate?.cost_unknown) || 0,
      billable: Number(aggregate?.billable_requests) || 0,
    },
  };
}

function assertCostState(detail) {
  const states = ['cost' in detail, 'cost_unknown' in detail, 'cost_unbilled' in detail];
  assert.equal(states.filter(Boolean).length, 1, `三态必须恰好一个：${JSON.stringify(detail)}`);
  if ('cost' in detail) {
    assert.equal(typeof detail.cost, 'number');
    assert.ok(Number.isFinite(detail.cost) && detail.cost >= 0);
    assert.ok(MODES.has(detail.cost_mode), `cost_mode 枚举：${detail.cost_mode}`);
    if ('cost_tier' in detail) assert.equal(detail.cost_mode, 'expression');
  }
}

test.before(() => resetUnit());

test('AC2-1 按量：detail.cost 与计数表增量精确相等', () => {
  resetUnit();
  const pricing = {
    configured: true,
    mode: 'usage',
    input: 3,
    output: 15,
    cacheWrite: 3.75,
    cacheRead: 0.3,
    request: 0.001,
    multiplier: 1.5,
  };
  const resource = makeResource('t3-cost-usage', pricing);
  const row = rowFor(pricing);
  const detail = captureUsage({
    resource,
    row,
    usage: {
      inputTokens: 1000,
      outputTokens: 500,
      detail: { cache: { read_tokens: 200, creation_tokens: 0 } },
    },
  });
  assert.deepEqual(detail, { cost: 0.01644, cost_mode: 'usage' });
  const counters = countersFor(resource.id);
  assert.equal(counters.model.cost, detail.cost);
  assert.equal(counters.aggregate.cost, detail.cost);
  assert.equal(counters.model.billable, 1);
  assert.equal(counters.model.unknown, 0);
});

test('AC2-2 按次：每次价原样入账，倍率忽略', () => {
  resetUnit();
  const pricing = { configured: true, mode: 'per_request', request: 0.0625, multiplier: 2 };
  const resource = makeResource('t3-cost-perreq', pricing);
  const detail = captureUsage({
    resource,
    row: rowFor(pricing),
    usage: { inputTokens: 100, outputTokens: 50 },
  });
  assert.deepEqual(detail, { cost: 0.0625, cost_mode: 'per_request' });
  const counters = countersFor(resource.id);
  assert.equal(counters.model.cost, detail.cost);
  assert.equal(counters.aggregate.cost, detail.cost);
});

test('AC2-3 按单位：非对话单位用量', () => {
  resetUnit();
  const pricing = {
    configured: true,
    mode: 'per_unit',
    unit: 'tokens',
    unitSize: 1_000_000,
    unitPrice: 2,
  };
  const resource = makeResource('t3-cost-unit', pricing, {
    modelType: 'embedding',
    endpointType: 'embeddings',
    endpointPath: '/v1/embeddings',
  });
  const detail = captureUsage({
    resource,
    row: rowFor(pricing),
    usage: { inputTokens: 1200, outputTokens: 0, units: { tokens: 1200 } },
    path: '/v1/embeddings',
  });
  assert.deepEqual(detail, { cost: 0.0024, cost_mode: 'per_unit' });
  assert.equal(countersFor(resource.id).model.cost, detail.cost);
});

test('AC2-4 表达式：cost_tier 等于命中档位', () => {
  resetUnit();
  const pricing = {
    configured: true,
    mode: 'expression',
    expression: 'tier("peak", p * 2 + c * 8)',
    multiplier: 1,
  };
  const resource = makeResource('t3-cost-expr', pricing);
  const detail = captureUsage({
    resource,
    row: rowFor(pricing),
    usage: { inputTokens: 1000, outputTokens: 500 },
  });
  assert.deepEqual(detail, { cost: 0.006, cost_mode: 'expression', cost_tier: 'peak' });
  assert.equal(countersFor(resource.id).model.cost, detail.cost);
});

test('AC3-1 算出费用：只有 cost/cost_mode（可带 cost_tier）', () => {
  const usage = captureUsage({
    resource: makeResource('t3-state-known', { configured: true, mode: 'usage', input: 3 }),
    row: rowFor({ configured: true, mode: 'usage', input: 3 }),
    usage: { inputTokens: 1000 },
  });
  assertCostState(usage);
  assert.deepEqual(Object.keys(usage).sort(), ['cost', 'cost_mode']);
});

test('AC3-2 费用未知两例', () => {
  resetUnit();
  const usage = captureUsage({
    resource: makeResource('t3-unknown-zero', { configured: true, mode: 'usage', request: 0.001 }),
    row: rowFor({ configured: true, mode: 'usage', request: 0.001 }),
    usage: { inputTokens: 0, outputTokens: 0 },
  });
  assert.deepEqual(usage, { cost_unknown: true });
  const counters = countersFor(db.prepare('SELECT MAX(id) AS id FROM resources').get().id);
  assert.equal(counters.model.unknown, 1);
  assert.equal(counters.model.cost, 0);

  resetUnit();
  const exprPricing = {
    configured: true,
    mode: 'expression',
    // 保存试算用 0 用量走 else；实际请求 output=1 触发除零。
    expression: 'c == 0.000001 ? fixed(0.01) / 0 : fixed(0.02)',
  };
  const expr = captureUsage({
    resource: makeResource('t3-unknown-expr', exprPricing),
    row: rowFor(exprPricing),
    usage: { inputTokens: 10, outputTokens: 1 },
  });
  assert.deepEqual(expr, { cost_unknown: true });
});

test('AC3-3 未计费：只有 cost_unbilled，计数表沿用现状', () => {
  resetUnit();
  const resource = makeResource('t3-unbilled-row');
  const detail = captureUsage({
    resource,
    row: null,
    usage: { inputTokens: 10, outputTokens: 10 },
  });
  assert.deepEqual(detail, { cost_unbilled: true });
  const counters = countersFor(resource.id);
  assert.equal(counters.model.billable, 0);
  assert.equal(counters.model.unknown, 1);
  assert.equal(counters.model.cost, 0);
});

test('AC3-5 三态互斥：未计费优先、估算已知去掉 cost_unknown、applyAiUsage 不污染输入', () => {
  resetUnit();
  // ① 非对话、未配置、上游不返回用量：入口先写 cost_unknown，recordGatewayUsage 归一为 cost_unbilled。
  const unbilled = makeResource('t3-tri-unbilled');
  const captured = [];
  const usage = {
    inputTokens: 0,
    outputTokens: 0,
    detail: { cost_unknown: true, units: { requests: 1 } },
  };
  applyAiUsage({}, usage, (res, context) => captured.push(context));
  assert.equal(captured[0].detail.cost_unknown, undefined, 'applyAiUsage 必须剥掉费用键');
  assert.equal(usage.detail.cost_unknown, true, '不得改动估算输入原对象');
  const detailUnbilled = captureUsage({ resource: unbilled, row: null, usage });
  assert.deepEqual(detailUnbilled, { cost_unbilled: true });

  // ② 按张数判未知但估算按 token 算得出费用：只写 cost。
  resetUnit();
  const pricing = {
    configured: true,
    mode: 'per_unit',
    unit: 'tokens',
    unitSize: 1_000_000,
    unitPrice: 2,
  };
  const known = makeResource('t3-tri-known', pricing, {
    modelType: 'embedding',
    endpointType: 'embeddings',
    endpointPath: '/v1/embeddings',
  });
  const detailKnown = captureUsage({
    resource: known,
    row: rowFor(pricing),
    usage: {
      inputTokens: 1000,
      outputTokens: 0,
      detail: { cost_unknown: true },
      units: { tokens: 1000 },
    },
  });
  assert.deepEqual(detailKnown, { cost: 0.002, cost_mode: 'per_unit' });
});

/* 模拟 onUsage 顺序：applyAiUsage 先写用量，recordGatewayUsage 写费用键时抛错。 */
function writeDegradedRow({ resource, row, usage, path: rowPath }) {
  let detail = {};
  const merge = (_res, patch) => {
    if (patch.detail) detail = { ...detail, ...patch.detail };
  };
  applyAiUsage({}, usage, merge);
  let costWrites = 0;
  recordGatewayUsage({
    aggregate: { id: 9001, name: 't3 聚合' },
    upstreamInfo: { resource, protocol: 'openai', model: row?.model || 't3-row-model', row },
    usage,
    path: rowPath,
    res: {},
    setAccessContext: () => {
      costWrites += 1;
      throw new Error('t3 write failed');
    },
  });
  assert.equal(costWrites, 1, '写费用键必须失败一次');
  const recorded = { ...detail };
  recordAccessLog({
    createdAt: new Date(Date.now() - 60_000).toISOString(),
    kind: 'ai',
    targetType: 'ai',
    targetName: 't3 聚合',
    slug: 't3-snap-agg',
    method: 'POST',
    path: rowPath,
    status: 200,
    bytes: 1,
    durationMs: 1,
    model: row?.model || 't3-row-model',
    inputTokens: usage.inputTokens || 0,
    outputTokens: usage.outputTokens || 0,
    detail: recorded,
  });
  return recorded;
}

function degradedChannel(resourceId) {
  flushAccessLogs();
  const stats = getTrafficStats({ range: '30d', now: Date.now(), tzMinutes: 0 });
  const channel = stats.ai.channels.find((item) => item.channelKey === `id:${resourceId}`);
  assert.ok(channel, '写失败行必须归入对应渠道');
  return channel;
}

test('AC3-6 写入失败不影响响应与计数；统计按无键行计定格未知（对话入口）', () => {
  resetUnit();
  const pricing = { configured: true, mode: 'usage', input: 3 };
  const resource = makeResource('t3-write-fail', pricing);
  const detail = writeDegradedRow({
    resource,
    row: rowFor(pricing),
    usage: { inputTokens: 1000, outputTokens: 0, detail: { resource_id: resource.id } },
    path: '/v1/chat/completions',
  });
  for (const key of COST_KEYS) assert.equal(key in detail, false, `写失败行不得有 ${key}`);
  const counters = countersFor(resource.id);
  assert.equal(counters.model.billable, 1);
  assert.equal(counters.model.cost, 0.003);
  const channel = degradedChannel(resource.id);
  assert.equal(channel.estimatedCost, null, '无键行不得按当前价回算');
  assert.equal(channel.costStatus, 'error');
  assert.equal(channel.costUnknownRequests, 1);
  assert.equal(channel.costTotalRequests, 1);
  assert.equal(channel.costEvaluatedRequests, 0);
});

test('AC3-6 非对话入口写费用键失败：行无任何费用键，统计按定格未知计', () => {
  resetUnit();
  const pricing = {
    configured: true,
    mode: 'per_unit',
    unit: 'tokens',
    unitSize: 1_000_000,
    unitPrice: 2,
  };
  const resource = makeResource('t3-write-fail-nonchat', pricing, {
    modelType: 'embedding',
    endpointType: 'embeddings',
    endpointPath: '/v1/embeddings',
  });
  const detail = writeDegradedRow({
    resource,
    row: rowFor(pricing),
    usage: {
      inputTokens: 1200,
      outputTokens: 0,
      units: { tokens: 1200 },
      detail: { resource_id: resource.id, cost_unknown: true },
    },
    path: '/v1/embeddings',
  });
  for (const key of COST_KEYS) assert.equal(key in detail, false, `写失败行不得有 ${key}`);
  const counters = countersFor(resource.id);
  assert.equal(counters.model.billable, 1);
  assert.equal(counters.model.cost, 0.0024);
  const channel = degradedChannel(resource.id);
  assert.equal(channel.estimatedCost, null, '无键行不得按当前价回算');
  assert.equal(channel.costStatus, 'error');
  assert.equal(channel.costUnknownRequests, 1);
  assert.equal(channel.costTotalRequests, 1);
});

test('S-13 费用构造抛错不穿透：不抛异常、计数照常、该行无费用键', () => {
  resetUnit();
  const pricing = { configured: true, mode: 'usage', input: 3 };
  const resource = makeResource('t3-build-fail', pricing);
  const usage = { inputTokens: 1000, outputTokens: 0, detail: { resource_id: resource.id } };
  let detail = {};
  applyAiUsage({}, usage, (_res, patch) => {
    if (patch.detail) detail = { ...detail, ...patch.detail };
  });
  const writes = [];
  assert.doesNotThrow(() => {
    recordGatewayUsage({
      aggregate: { id: 9001, name: 't3 聚合' },
      upstreamInfo: { resource, protocol: 'openai', model: 't3-row-model', row: rowFor(pricing) },
      usage,
      path: '/v1/chat/completions',
      res: {},
      setAccessContext: (_res, patch) => writes.push(patch),
      // 注入一个构造阶段抛错的 costInfo 生成器（生产默认 buildCostDetail）。
      buildDetail: () => {
        throw Object.assign(new Error('t3 build failed'), { code: 'T3_BUILD' });
      },
    });
  }, '构造抛错不得传给 onUsage 调用方');
  assert.equal(writes.length, 0, '构造失败不得写费用键');
  for (const key of COST_KEYS) assert.equal(key in detail, false, `构造失败行不得有 ${key}`);
  const counters = countersFor(resource.id);
  assert.equal(counters.model.billable, 1);
  assert.equal(counters.model.cost, 0.003);
  assert.equal(counters.aggregate.billable, 1);
  assert.equal(counters.aggregate.cost, 0.003);
});

test('AC3-7 单次费用上限：按量、按次补齐', () => {
  const usageRow = (pricing) => rowFor(pricing);
  // 价格归一（pricingNumber）会把 Infinity/NaN 归 0，所以异常值放在用量上构造；
  // 按次的 Infinity/NaN 不可构造（request 走同一归一），只覆盖负数与超上限。
  const cases = [
    ['usage Infinity', { configured: true, mode: 'usage', input: 3 }, { inputTokens: Infinity }],
    [
      'usage NaN',
      { configured: true, mode: 'usage', input: 3 },
      { inputTokens: Infinity, cacheReadTokens: Infinity },
    ],
    [
      'usage 负数',
      { configured: true, mode: 'usage', input: 3, multiplier: -1 },
      { inputTokens: 1_000_000 },
    ],
    ['usage 超上限', { configured: true, mode: 'usage', input: 2e12 }, { inputTokens: 1_000_000 }],
    ['per_request 负数', { configured: true, mode: 'per_request', request: -1 }, {}],
    ['per_request 超上限', { configured: true, mode: 'per_request', request: 2e12 }, {}],
  ];
  for (const [label, pricing, usage] of cases) {
    const result = estimateRequestCost({
      resource: { ai: { modelType: 'chat' } },
      row: usageRow(pricing),
      usage,
      path: '/v1/chat/completions',
    });
    assert.deepEqual(result, { cost: null, billable: true, costUnknown: true }, label);
  }

  const atLimit = estimateRequestCost({
    resource: { ai: { modelType: 'chat' } },
    row: usageRow({ configured: true, mode: 'usage', input: 1e12 }),
    usage: { inputTokens: 1_000_000 },
    path: '/v1/chat/completions',
  });
  assert.equal(atLimit.cost, 1e12);
  assert.equal(atLimit.costUnknown, false);
  assert.equal(atLimit.mode, 'usage');

  const perRequestLimit = estimateRequestCost({
    resource: { ai: { modelType: 'chat' } },
    row: usageRow({ configured: true, mode: 'per_request', request: 1e12 }),
    usage: {},
  });
  assert.equal(perRequestLimit.cost, 1e12);
  assert.equal(perRequestLimit.mode, 'per_request');
  // 按次 NaN 不可构造：perRequestModeCost 用 Number(request)||0 把 NaN 归 0。
});

test('AC8-1 档位再校验：合法档位名照写（超长档位名在保存/解析阶段即被拒绝）', () => {
  resetUnit();
  const pricing = {
    configured: true,
    mode: 'expression',
    // 解析器只接受 1–32 个码点的档位名；写入前的同一规则是防御性再校验。
    expression: 'tier("peak", fixed(0.01))',
    multiplier: 1,
  };
  const detail = captureUsage({
    resource: makeResource('t3-tier-ok', pricing),
    row: rowFor(pricing),
    usage: { inputTokens: 10, outputTokens: 10 },
  });
  assert.equal(detail.cost, 0.01);
  assert.equal(detail.cost_mode, 'expression');
  assert.equal(detail.cost_tier, 'peak');
});

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(unitDataDir, { recursive: true, force: true });
});

/* ------------------------- 真实 HTTP 网关集成 ------------------------- */

const TOKEN = 't3-cost-gateway-token';
const KEY = 't3-cost-upstream-key';
const serverDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-cost-http-'));
// 3.0 空库不生成 secret.key；AI 资源写 API Key 需要配对 key（见 schema-3.0 §9）。
generateSecretKey(path.join(serverDataDir, 'secret.key'));
let mockPort = 0;
let child = null;
let base = '';
let cookie = '';
let serverLog = '';
let mode = 'ok';
let lastRowId = 0;
const sockets = new Set();
const resources = {};

function sendJson(res, status, value) {
  const text = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

function sendMockEmbeddings(res) {
  sendJson(res, 200, {
    object: 'list',
    data: [{ object: 'embedding', index: 0, embedding: [0.1] }],
    model: 't3-model',
    usage: { prompt_tokens: 1200, total_tokens: 1200 },
  });
}

function sendMockChat(res) {
  sendJson(res, 200, {
    id: 'chatcmpl-t3',
    object: 'chat.completion',
    model: 't3-model',
    choices: [{ index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }],
    usage: {
      prompt_tokens: 1000,
      completion_tokens: 500,
      total_tokens: 1500,
      prompt_tokens_details: { cached_tokens: 200 },
    },
  });
}

function sendMockMessages(res) {
  sendJson(res, 200, {
    id: 'msg_t3',
    type: 'message',
    role: 'assistant',
    model: 't3-model',
    content: [{ type: 'text', text: 'pong' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 1000, output_tokens: 500 },
  });
}

/* 错误/流式模式：返回 true 表示已处理。 */
function handleMockMode(res) {
  if (mode === 'bad-request') {
    sendJson(res, 400, { error: { message: 't3 bad request T3_UPSTREAM_MARKER' } });
    return true;
  }
  if (mode === 'upstream-500') {
    sendJson(res, 500, { error: { message: 't3 upstream boom' } });
    return true;
  }
  if (mode === 'sse-error') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('event: error\ndata: {"message":"t3 stream error"}\n\n');
    return true;
  }
  if (mode === 'stream-hang') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"type":"message_start","message":{"id":"msg_1"}}\n\n');
    sockets.add(res.socket);
    const timer = setTimeout(() => res.end(), 5000);
    timer.unref?.();
    return true;
  }
  return false;
}

function handleMockEnd(req, res) {
  if (handleMockMode(res)) return;
  if (req.url === '/v1/messages/count_tokens') {
    sendJson(res, 200, { input_tokens: 231 });
    return;
  }
  if (req.url === '/v1/embeddings') {
    sendMockEmbeddings(res);
    return;
  }
  if (req.url === '/v1/chat/completions') {
    sendMockChat(res);
    return;
  }
  if (req.url === '/v1/messages') {
    sendMockMessages(res);
    return;
  }
  sendJson(res, 404, { error: { message: 'not found' } });
}

const mockServer = http.createServer((req, res) => {
  req.on('data', () => {});
  req.on('end', () => handleMockEnd(req, res));
});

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

async function waitForServer() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`临时服务提前退出：\n${serverLog}`);
    try {
      const response = await fetch(`${base}/api/v1/auth/me`);
      if (response.ok) return;
    } catch {
      /* not ready */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

async function api(pathname, { method = 'GET', body, headers = {} } = {}) {
  const finalHeaders = { ...headers };
  if (body !== undefined) finalHeaders['content-type'] = 'application/json';
  if (cookie) finalHeaders.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* 非 JSON 响应 */
  }
  return { response, text, json };
}

function gateway(slug, pathname, { method = 'POST', body, headers = {} } = {}) {
  const finalHeaders = {
    authorization: `Bearer ${TOKEN}`,
    'x-api-key': TOKEN,
    'anthropic-version': '2023-06-01',
    ...headers,
  };
  if (body !== undefined) finalHeaders['content-type'] = 'application/json';
  return fetch(`${base}/cc/${slug}${pathname}`, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function readNewRow() {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const result = await api('/api/v1/logs/access?range=30d&pageSize=100');
    if (!result.json) throw new Error(`读取访问日志失败：${result.text}`);
    const item = result.json.data.find((row) => row.id > lastRowId);
    if (item) {
      lastRowId = item.id;
      return item;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('没有读到新访问日志行');
}

async function createGatewayResource(
  key,
  { modelType = 'chat', endpoints, pricing, protocol = 'openai' },
) {
  const created = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: `t3 ${key}`,
      slug: `t3-cost-${key}`,
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol,
        modelType,
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 't3-model',
        auth: 'bearer',
        allowPrivate: true,
        apiKey: KEY,
        endpoints,
        ...(pricing
          ? {
              models: [
                {
                  model: 't3-model',
                  mappings: ['t3-model'],
                  type: modelType,
                  pricing,
                },
              ],
            }
          : {}),
      },
    },
  });
  assert.equal(created.response.status, 201, created.text);
  const aggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: `t3 ${key} 聚合`,
      slug: `t3-cost-agg-${key}`,
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: { modelIds: [created.json.data.resource.id], strategy: 'first', failover: false },
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);
  resources[key] = {
    resource: created.json.data.resource,
    aggregate: aggregate.json.data.aggregate,
    slug: `t3-cost-agg-${key}`,
  };
  return resources[key];
}

function resetCounters(key) {
  const database = new Database(path.join(serverDataDir, 'subdeck.db'));
  try {
    database
      .prepare(
        'DELETE FROM ai_usage_counters WHERE (scope_type = ? AND scope_id = ?) OR (scope_type = ? AND scope_id = ?)',
      )
      .run('model', resources[key].resource.id, 'aggregate', resources[key].aggregate.id);
  } finally {
    database.close();
  }
}

function withServerDb(fn) {
  const database = new Database(path.join(serverDataDir, 'subdeck.db'));
  try {
    return fn(database);
  } finally {
    database.close();
  }
}

function readCounters(scopeType, scopeId) {
  const database = new Database(path.join(serverDataDir, 'subdeck.db'));
  try {
    const row = database
      .prepare(
        `SELECT cost, cost_unknown, billable_requests FROM ai_usage_counters
          WHERE scope_type = ? AND scope_id = ? AND period_type = 'day'
          ORDER BY period_key DESC LIMIT 1`,
      )
      .get(scopeType, scopeId);
    return {
      cost: Number(row?.cost) || 0,
      unknown: Number(row?.cost_unknown) || 0,
      billable: Number(row?.billable_requests) || 0,
    };
  } finally {
    database.close();
  }
}

function chatBody() {
  return { model: 't3-model', messages: [{ role: 'user', content: 'hi T3_BODY_MARKER' }] };
}

async function createGatewayResources() {
  await createGatewayResource('usage', {
    endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
    pricing: {
      configured: true,
      mode: 'usage',
      input: 3,
      output: 15,
      cacheWrite: 3.75,
      cacheRead: 0.3,
      request: 0.001,
      multiplier: 1.5,
    },
  });
  await createGatewayResource('perreq', {
    protocol: 'anthropic',
    endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    pricing: { configured: true, mode: 'per_request', request: 0.0625, multiplier: 2 },
  });
  await createGatewayResource('unit', {
    modelType: 'embedding',
    endpoints: [{ type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
    pricing: {
      configured: true,
      mode: 'per_unit',
      unit: 'tokens',
      unitSize: 1_000_000,
      unitPrice: 2,
    },
  });
  await createGatewayResource('expr', {
    endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
    pricing: { configured: true, mode: 'expression', expression: 'tier("peak", p * 2 + c * 8)' },
  });
  await createGatewayResource('unbilled', {
    endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
  });
}

before(async () => {
  mockPort = await new Promise((resolve) => {
    mockServer.listen(0, '127.0.0.1', () => resolve(mockServer.address().port));
  });
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: serverDataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      ADMIN_PASSWORD: '',
      AI_THINKING_MODE: 'off',
      TRUST_PROXY: '127.0.0.1',
      PROXY_SECRET: '',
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
  const setup = await api('/api/v1/auth/setup', {
    method: 'POST',
    body: { username: 't3cost', password: 't3-cost-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
  await createGatewayResources();
});

after(async () => {
  for (const socket of sockets) {
    try {
      socket.destroy();
    } catch {
      /* closed */
    }
  }
  mockServer.close();
  if (child && child.exitCode === null) child.kill('SIGTERM');
  await new Promise((resolve) => setTimeout(resolve, 300));
  fs.rmSync(serverDataDir, { recursive: true, force: true });
});

function updateUsageModelPricing(input, output) {
  const serverDb = new Database(path.join(serverDataDir, 'subdeck.db'));
  try {
    const row = serverDb
      .prepare('SELECT ai_models FROM resources WHERE id = ?')
      .get(resources.usage.resource.id);
    const models = JSON.parse(row.ai_models || '[]');
    for (const model of models) model.pricing = { ...model.pricing, input, output };
    serverDb
      .prepare('UPDATE resources SET ai_models = ? WHERE id = ?')
      .run(JSON.stringify(models), resources.usage.resource.id);
  } finally {
    serverDb.close();
  }
}

async function sendUsageChatBatch(count) {
  const rows = [];
  for (let index = 0; index < count; index += 1) {
    const response = await gateway(resources.usage.slug, '/v1/chat/completions', {
      body: chatBody(),
    });
    assert.equal(response.status, 200);
    await response.text();
    rows.push(await readNewRow());
  }
  return rows;
}

test('AC1-2 改价后的新请求按新价，旧定格行不变', async () => {
  const before = await sendUsageChatBatch(2);
  for (const row of before) {
    assert.deepEqual(
      { cost: row.detail.cost, cost_mode: row.detail.cost_mode },
      { cost: 0.01644, cost_mode: 'usage' },
    );
  }

  updateUsageModelPricing(999, 999);
  const afterRows = await sendUsageChatBatch(2);
  const expected =
    Math.round(((800 * 999 + 500 * 999 + 200 * 0.3) / 1e6 + 0.001) * 1.5 * 1e6) / 1e6;
  for (const row of afterRows) assert.equal(row.detail.cost, expected);
  // 旧行 detail 一个字节不变。
  const again = await api('/api/v1/logs/access?range=30d&pageSize=100');
  const oldRows = again.json.data.filter((row) => before.some((item) => item.id === row.id));
  for (const row of oldRows) {
    assert.deepEqual(
      { cost: row.detail.cost, cost_mode: row.detail.cost_mode },
      { cost: 0.01644, cost_mode: 'usage' },
    );
  }

  // 统计 = 旧定格 + 新定格；不改价重算，也不返回旧记录字段。
  const stats = await api('/api/v1/stats/traffic?range=30d');
  assert.equal(stats.response.status, 200, stats.text);
  const channel = stats.json.data.ai.channels.find(
    (item) => item.channelKey === `id:${resources.usage.resource.id}`,
  );
  assert.ok(channel, 'usage 渠道必须出现在统计中');
  const sum = 2 * 0.01644 + 2 * expected;
  assert.ok(
    Math.abs(channel.estimatedCost - sum) < 1e-12,
    `统计金额 ${channel.estimatedCost} ≠ ${sum}`,
  );
  assert.equal(channel.costStatus, 'configured');
  assert.equal(channel.costUnknownRequests, 0);
  assert.equal(channel.costEvaluatedRequests, 4);
  assert.equal(channel.costTotalRequests, 4);
  assert.equal('legacyCostRequests' in channel, false);
  assert.equal('legacyCostRequests' in stats.json.data.ai, false);

  // 恢复 P1，避免影响后续用例。
  updateUsageModelPricing(3, 15);
});

test('AC2 / AC3-1 三入口四种计费方式：日志与计数表同一个数', async () => {
  const cases = [
    ['usage', '/v1/chat/completions', chatBody(), 0.01644, 'usage'],
    ['perreq', '/v1/messages', { ...chatBody(), max_tokens: 32 }, 0.0625, 'per_request'],
    ['unit', '/v1/embeddings', { model: 't3-model', input: 'hi' }, 0.0024, 'per_unit'],
    // 表达式用 p（计费输入）与 c：mock 的 cacheRead=200 使 p=0.0008 → 0.0016+0.004。
    ['expr', '/v1/chat/completions', chatBody(), 0.0056, 'expression'],
  ];
  for (const [key, pathname, body, expected, modeLabel] of cases) {
    resetCounters(key);
    const beforeModel = readCounters('model', resources[key].resource.id);
    const beforeAgg = readCounters('aggregate', resources[key].aggregate.id);
    const response = await gateway(resources[key].slug, pathname, { body });
    assert.equal(response.status, 200);
    await response.text();
    const row = await readNewRow();
    assert.equal(row.detail.cost, expected, `${key}: detail.cost`);
    assert.equal(row.detail.cost_mode, modeLabel, `${key}: cost_mode`);
    if (key === 'expr') assert.equal(row.detail.cost_tier, 'peak');
    const afterModel = readCounters('model', resources[key].resource.id);
    const afterAgg = readCounters('aggregate', resources[key].aggregate.id);
    assert.equal(afterModel.cost - beforeModel.cost, row.detail.cost, `${key}: 模型计数`);
    assert.equal(afterAgg.cost - beforeAgg.cost, row.detail.cost, `${key}: 聚合计数`);
    assert.equal(afterModel.billable - beforeModel.billable, 1);
    assert.equal(afterModel.unknown, beforeModel.unknown);
  }
});

async function abortStreamingRequest() {
  mode = 'stream-hang';
  await new Promise((resolve) => {
    const target = new URL(`/cc/${resources.perreq.slug}/v1/messages`, base);
    const payload = JSON.stringify({ ...chatBody(), max_tokens: 32, stream: true });
    const request = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.pathname,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
          'x-api-key': TOKEN,
          'anthropic-version': '2023-06-01',
        },
      },
      (response) => {
        response.resume();
        setTimeout(() => {
          request.destroy();
          resolve();
        }, 150);
      },
    );
    request.on('error', () => {});
    request.end(payload);
  });
  mode = 'ok';
}

test('AC3-4 非计费请求一个键都不写（count_tokens / 4xx / stream_error）', async () => {
  const cases = [
    [
      'count-tokens',
      () => gateway(resources.perreq.slug, '/v1/messages/count_tokens', { body: chatBody() }),
    ],
    [
      'upstream-4xx',
      () => {
        mode = 'bad-request';
        return gateway(resources.usage.slug, '/v1/chat/completions', { body: chatBody() });
      },
    ],
    [
      'embeddings-4xx',
      () => {
        mode = 'bad-request';
        return gateway(resources.unit.slug, '/v1/embeddings', {
          body: { model: 't3-model', input: 'hi' },
        });
      },
    ],
    [
      'stream-error',
      () => {
        mode = 'sse-error';
        return gateway(resources.expr.slug, '/v1/chat/completions', {
          body: { ...chatBody(), stream: true },
        });
      },
    ],
  ];
  for (const [label, send] of cases) {
    const response = await send();
    await response.text();
    mode = 'ok';
    const row = await readNewRow();
    for (const key of COST_KEYS) {
      assert.equal(key in row.detail, false, `${label} 不得写 ${key}`);
    }
  }
});

test('AC3-4 客户端中断 499 与上游 5xx 不写费用键', async () => {
  await abortStreamingRequest();
  const abortRow = await readNewRow();
  assert.equal(abortRow.status, 499);
  for (const key of COST_KEYS) {
    assert.equal(key in abortRow.detail, false, `499 不得写 ${key}`);
  }

  // 5xx 放最后：上游 500 会让资源进入冷却，避免影响后续请求。
  mode = 'upstream-500';
  const failed = await gateway(resources.perreq.slug, '/v1/messages', {
    body: { ...chatBody(), max_tokens: 32 },
  });
  assert.ok(failed.status >= 500);
  await failed.text();
  mode = 'ok';
  const failRow = await readNewRow();
  for (const key of COST_KEYS) {
    assert.equal(key in failRow.detail, false, `5xx 不得写 ${key}`);
  }
});

test('AC3-5 三态互斥（HTTP 样本）', async () => {
  const response = await gateway(resources.unbilled.slug, '/v1/chat/completions', {
    body: chatBody(),
  });
  assert.equal(response.status, 200);
  await response.text();
  const row = await readNewRow();
  assert.deepEqual(
    Object.keys(row.detail).filter((key) => COST_KEYS.includes(key)),
    ['cost_unbilled'],
  );
});

test('AC8-1 / AC8-2 detail 只多五个键且不含敏感内容', async () => {
  const response = await gateway(resources.usage.slug, '/v1/chat/completions', {
    body: chatBody(),
    headers: { authorization: `Bearer t3-secret-marker` },
  });
  assert.equal(response.status, 200);
  await response.text();
  const row = await readNewRow();
  const text = JSON.stringify(row.detail);
  assert.doesNotMatch(text, /t3-secret-marker|127\.0\.0\.1|T3_BODY_MARKER|T3_UPSTREAM_MARKER/);
  assert.equal(row.detail.cost_mode, 'usage');
});

test('AC4-4 清理后统计为空；之后的新请求按定格计，audit_logs 保留', async () => {
  // 临时库模拟发版交接的清理：只删 access_logs 与 ai_usage_counters，保留 audit_logs。
  const auditBefore = withServerDb((database) => {
    database
      .prepare(
        `INSERT INTO audit_logs (created_at, action, target_type, target_name)
         VALUES (?, 't3.audit', '', 't3 保留样本')`,
      )
      .run(new Date().toISOString());
    database.exec('DELETE FROM access_logs; DELETE FROM ai_usage_counters;');
    return database.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n;
  });
  const auditAfter = withServerDb(
    (database) => database.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n,
  );
  assert.equal(auditAfter, auditBefore, 'audit_logs 必须保留');

  for (const range of ['24h', '7d', '30d']) {
    const stats = await api(`/api/v1/stats/traffic?range=${range}`);
    assert.equal(stats.response.status, 200, stats.text);
    const ai = stats.json.data.ai;
    assert.deepEqual(ai.channels, [], `${range}: 清理后渠道为空`);
    assert.equal(ai.estimatedCost, null);
    assert.equal(ai.costStatus, 'unconfigured');
    assert.equal(ai.units.costUnknownRequests, 0);
    assert.ok(Array.isArray(ai.holidayData) && ai.holidayData.length > 0, 'holidayData 保留');
    assert.equal('holidayDataMissingYears' in ai, false);
  }
  const counters = withServerDb((database) =>
    database
      .prepare(
        `SELECT COALESCE(SUM(cost), 0) AS cost, COALESCE(SUM(billable_requests), 0) AS billable
           FROM ai_usage_counters`,
      )
      .get(),
  );
  assert.equal(Number(counters.cost), 0);
  assert.equal(Number(counters.billable), 0);

  const rows = await sendUsageChatBatch(2);
  const sum = rows.reduce((total, row) => total + row.detail.cost, 0);
  const stats = await api('/api/v1/stats/traffic?range=30d');
  const channel = stats.json.data.ai.channels.find(
    (item) => item.channelKey === `id:${resources.usage.resource.id}`,
  );
  assert.ok(channel, '清理后的新请求必须出现在统计中');
  assert.ok(Math.abs(channel.estimatedCost - sum) < 1e-12);
  assert.equal(channel.costEvaluatedRequests, 2);
  assert.equal(channel.costTotalRequests, 2);
  assert.equal(channel.costUnknownRequests, 0);
  assert.equal('legacyCostRequests' in channel, false);
});
