import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * P5 计费与协议 golden parity：39f523c 基线 worktree 与当前实现逐项比较。
 * 两侧数据库都用独立临时 DATA_DIR；只做模块级纯计算与计数写入，无网络。
 * B01-B16 比较 estimate 返回值；B19-B20 比较预算阻断与计数行。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = '39f523c';
const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-p5-billing-wt-'));
const baseData = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-p5-billing-base-'));
const newData = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-p5-billing-new-'));

let old = null;
let current = null;
let oldDb = null;
let newDb = null;

const CASES = [
  {
    id: 'B01',
    pricing: { mode: 'usage', input: 2, output: 8, configured: true },
    expected: 0.006,
    usage: { inputTokens: 1000, outputTokens: 500 },
  },
  {
    id: 'B02',
    pricing: {
      mode: 'usage',
      input: 1,
      output: 2,
      cacheRead: 0.1,
      cacheWrite: 1.25,
      configured: true,
    },
    usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 400, cacheWriteTokens: 100 },
    protocol: 'anthropic',
    path: '/v1/messages',
  },
  {
    id: 'B03',
    pricing: {
      mode: 'usage',
      input: 1,
      output: 2,
      cacheRead: 0.1,
      configured: true,
    },
    usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 400 },
    protocol: 'openai',
    path: '/v1/chat/completions',
  },
  {
    id: 'B04',
    pricing: { mode: 'per_request', request: 0.01, configured: true },
    usage: {},
    expected: 0.01,
  },
  {
    id: 'B05',
    pricing: {
      mode: 'per_unit',
      unit: 'tokens',
      unitSize: 1000000,
      unitPrice: 2,
      configured: true,
    },
    usage: { inputTokens: 1200, outputTokens: 300 },
  },
  {
    id: 'B06',
    // 2026-11-26 契约：chat 仅支持 tokens；按次单位改用非对话类型验证
    // 「requests」兜底（旧基线此时读资源级 pricing，语义一致）。
    pricing: { mode: 'per_unit', unit: 'requests', unitPrice: 0.05, configured: true },
    usage: {},
    modelType: 'tts',
  },
  {
    id: 'B07',
    pricing: {
      mode: 'per_unit',
      unit: 'characters',
      unitSize: 10000,
      unitPrice: 0.2,
      configured: true,
    },
    expected: 0.5,
    usage: { units: { characters: 25000 } },
    modelType: 'tts',
  },
  {
    id: 'B08',
    pricing: {
      mode: 'per_unit',
      unit: 'audio_seconds',
      unitSize: 60,
      unitPrice: 0.006,
      configured: true,
    },
    usage: { units: { audio_seconds: 12.34 } },
    expected: 0.001234,
    modelType: 'asr',
  },
  {
    id: 'B09',
    pricing: { mode: 'per_unit', unit: 'images', unitPrice: 0.04, configured: true },
    expected: 0.12,
    usage: { units: { images: 3 } },
    modelType: 'image',
  },
  {
    id: 'B10',
    pricing: { mode: 'per_unit', unit: 'video_seconds', unitPrice: 0.6, configured: true },
    expected: 5.1,
    usage: { units: { video_seconds: 8.5 } },
    modelType: 'video',
  },
  {
    id: 'B11',
    pricing: { mode: 'expression', expression: 'p*1 + c*2', configured: true },
    usage: { inputTokens: 1000000, outputTokens: 500000 },
    createdAt: '2026-01-05 09:00',
    expected: 2,
  },
  {
    id: 'B12-peak',
    pricing: {
      mode: 'expression',
      expression: 'hour >= 9 && hour < 18 ? fixed(0.02) : fixed(0.01)',
      configured: true,
    },
    usage: { inputTokens: 10, outputTokens: 5 },
    createdAt: '2026-01-05 10:00',
  },
  {
    id: 'B12-offpeak',
    pricing: {
      mode: 'expression',
      expression: 'hour >= 9 && hour < 18 ? fixed(0.02) : fixed(0.01)',
      configured: true,
    },
    usage: { inputTokens: 10, outputTokens: 5 },
    createdAt: '2026-01-05 22:00',
  },
  {
    id: 'B13-holiday',
    pricing: { mode: 'expression', expression: 'holiday ? 0.02 : 0.01', configured: true },
    usage: {},
    createdAt: '2026-02-17 10:00',
  },
  {
    id: 'B13-workday',
    pricing: { mode: 'expression', expression: 'workday ? 0.02 : 0.01', configured: true },
    usage: {},
    createdAt: '2026-02-14 10:00',
  },
  {
    id: 'B13-missing-year',
    pricing: { mode: 'expression', expression: 'holiday ? 0.02 : 0.01', configured: true },
    usage: {},
    createdAt: '2035-01-02 10:00',
  },
  {
    id: 'B14-zero',
    pricing: { mode: 'usage', input: 0.001, output: 0.002, multiplier: 0, configured: true },
    usage: { inputTokens: 100, outputTokens: 50 },
  },
  {
    id: 'B14-fraction',
    pricing: { mode: 'usage', input: 0.001, output: 0.002, multiplier: 0.5, configured: true },
    usage: { inputTokens: 100, outputTokens: 50 },
  },
  {
    id: 'B14-large',
    pricing: { mode: 'usage', input: 0.001, output: 0.002, multiplier: 1000, configured: true },
    usage: { inputTokens: 100, outputTokens: 50 },
  },
  { id: 'B15-missing', usage: { inputTokens: 100 } },
  {
    id: 'B15-disabled',
    pricing: { mode: 'usage', configured: false },
    usage: { inputTokens: 100 },
  },
  {
    // AI-3：按量四项用量全 0 的成功请求记「费用未知」，不再记 0 元。
    id: 'B16-empty',
    pricing: { mode: 'usage', input: 1, output: 1, configured: true },
    usage: {},
    currentOnly: { cost: null, billable: true, costUnknown: true },
  },
  {
    id: 'B16-unknown-unit',
    // 2026-11-26 契约：行 unit 为空/与类型不兼容时取该行类型默认单位；
    // 旧基线保留未知单位并记 costUnknown。当前实现按 chat 默认 tokens 计费。
    pricing: { mode: 'per_unit', unit: 'widgets', unitPrice: 1, configured: true },
    usage: { inputTokens: 10 },
    currentOnly: {
      cost: 0.00001,
      billable: true,
      costUnknown: false,
      estimated: false,
      unit: 'tokens',
      unitsQuantity: 10,
      mode: 'per_unit',
    },
  },
  {
    id: 'B16-bad-expression',
    pricing: { mode: 'expression', expression: 'p / 0', configured: true },
    usage: { inputTokens: 10 },
  },
];

function normalizeGeneratedIds(value) {
  return JSON.parse(
    JSON.stringify(value ?? null).replace(/(msg|toolu|chatcmpl)[_-][0-9a-f]{32}/g, '$1_[id]'),
  );
}

/*
 * 2026-11-26 契约：计费只读命中模型行 pricing；基线 39f523c 读资源级 ai.pricing。
 * 同一份价格同时放进 row 与资源级字段，保证两侧输入等价；旧实现忽略 row。
 */
function rowFor(item) {
  return {
    model: 'p5-upstream',
    mappings: ['p5'],
    enabled: true,
    type: item.modelType || 'chat',
    endpoints: [],
    pricing: item.pricing,
  };
}

function resourceFor(item) {
  return {
    id: 0,
    name: 'p5',
    ai: {
      modelType: item.modelType || 'chat',
      pricing: item.pricing,
      models: [rowFor(item)],
    },
  };
}

function estimateInput(item) {
  return {
    resource: resourceFor(item),
    row: rowFor(item),
    usage: item.usage,
    protocol: item.protocol,
    path: item.path,
    createdAt: item.createdAt,
  };
}

function compareEstimate(item) {
  const input = estimateInput(item);
  const currentResult = current.estimateRequestCost(input);
  if (item.currentOnly) {
    assert.deepEqual(currentResult, item.currentOnly, `当前契约差异：${item.id}`);
    return;
  }
  const oldResult = old.estimateRequestCost(input);
  // AI-3：只在「算出费用」时多带 mode（表达式再带 tier）。先按旧字段子集对拍，
  // 再单独断言新增字段，避免给 expected 无条件补字段。
  const { mode, tier, ...legacyFields } = currentResult;
  // AI-3：按量/按次在当次费用处统一舍入到 6 位小数；旧基线保留未舍入值，
  // 只可能差在第 7 位小数，按 6 位归一后对拍。
  const roundCost = (value) =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.round(value * 1_000_000) / 1_000_000
      : value;
  assert.deepEqual(
    { ...legacyFields, cost: roundCost(legacyFields.cost) },
    { ...oldResult, cost: roundCost(oldResult.cost) },
    `计费差异：${item.id}`,
  );
  if (oldResult.billable && !oldResult.costUnknown) {
    assert.ok(
      mode === 'usage' || mode === 'per_request' || mode === 'per_unit' || mode === 'expression',
      `${item.id}: cost_mode 必须是四枚举之一`,
    );
    if (mode === 'expression' && tier !== undefined) {
      assert.equal(typeof tier, 'string', `${item.id}: cost_tier 类型`);
      assert.ok(tier.length > 0, `${item.id}: cost_tier 非空`);
    }
  } else {
    assert.equal(mode, undefined, `${item.id}: 未计费/未知不应带 mode`);
    assert.equal(tier, undefined, `${item.id}: 未计费/未知不应带 tier`);
  }
}

function rows(db) {
  return db
    .prepare(
      `SELECT scope_type, scope_id, period_type, period_key, tokens_in, tokens_out,
              requests, billable_requests, cost, cost_unknown, characters, audio_seconds,
              images, video_seconds, estimated_requests, soft_alert_at, hard_alert_at
         FROM ai_usage_counters ORDER BY scope_type, scope_id, period_type, period_key`,
    )
    .all();
}

const NOW = Date.parse('2026-11-10T04:00:00.000Z');
const BUDGET = {
  enabled: true,
  dailyTokens: null,
  monthlyTokens: null,
  dailyCost: 0.02,
  monthlyCost: null,
  softPercent: 80,
  hardAction: 'reject',
};
const RECORD_PRICING = { mode: 'per_request', request: 0.01, configured: true };
const RECORD_RESOURCE = {
  id: 11,
  name: 'p5-model',
  modelType: 'chat',
  ai: {
    // 基线读资源级价格；当前实现按 usage.model 命中行价格。
    pricing: RECORD_PRICING,
    models: [
      {
        model: 'p5-upstream',
        mappings: ['p5-model'],
        enabled: true,
        type: 'chat',
        endpoints: [],
        pricing: RECORD_PRICING,
      },
    ],
  },
};
const RECORD_AGGREGATE = {
  id: 7,
  name: 'p5-agg',
  kind: 'ai',
  config: { budget: BUDGET, strategy: 'first' },
};

function recordBoth(times, now = NOW) {
  for (let index = 0; index < times; index += 1) {
    old.recordAiUsage({
      aggregate: RECORD_AGGREGATE,
      resource: RECORD_RESOURCE,
      usage: {},
      now,
    });
    current.recordAiUsage({
      aggregate: RECORD_AGGREGATE,
      resource: RECORD_RESOURCE,
      model: 'p5-model',
      usage: {},
      now,
    });
  }
}

before(async () => {
  execFileSync('git', ['worktree', 'add', '--detach', worktree, BASE], { cwd: root });
  process.env.DATA_DIR = baseData;
  old = {
    ...(await import(`${worktree}/src/ai-budget.js`)),
    ...(await import(`${worktree}/src/ai-budget-config.js`)),
    protocol: await import(`${worktree}/src/ai-protocol.js`),
  };
  oldDb = (await import(`${worktree}/src/db.js`)).db;
  process.env.DATA_DIR = newData;
  current = {
    ...(await import('../src/modules/ai-gateway/usage/index.js')),
    ...(await import('../src/shared/ai/budget-config.js')),
    protocol: await import('../src/shared/ai/protocol/index.js'),
  };
  newDb = (await import('../src/db.js')).db;
});

after(() => {
  for (const db of [oldDb, newDb]) {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
  for (const dir of [baseData, newData]) fs.rmSync(dir, { recursive: true, force: true });
  try {
    execFileSync('git', ['worktree', 'remove', '--force', worktree], { cwd: root });
  } catch {
    fs.rmSync(worktree, { recursive: true, force: true });
  }
});

test('P5 协议：导出名与 39f523c 完全一致（新增 aiEndpointTypeFromPath 除外）', () => {
  const currentKeys = Object.keys(current.protocol).sort();
  const oldKeys = Object.keys(old.protocol).sort();
  assert.deepEqual(
    currentKeys.filter((key) => key !== 'aiEndpointTypeFromPath'),
    oldKeys,
  );
  assert.ok(currentKeys.includes('aiEndpointTypeFromPath'));
});

const ANTHROPIC_REQUESTS = [
  { model: 'm', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] },
  {
    model: 'm',
    system: [{ type: 'text', text: 'sys' }],
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'ok' },
          { type: 'tool_use', id: 'tool_1', name: 'fn', input: { a: 1 } },
        ],
      },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool_1', content: 'r' }] },
    ],
    tools: [{ name: 'fn', description: 'd', input_schema: { type: 'object' } }],
    tool_choice: { type: 'auto' },
    stop_sequences: ['END'],
    stream: true,
  },
];

const OPENAI_REQUESTS = [
  { model: 'm', messages: [{ role: 'user', content: 'hi' }] },
  {
    model: 'm',
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hi' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'fn', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'r' },
    ],
    tools: [{ type: 'function', function: { name: 'fn', parameters: { type: 'object' } } }],
    stop: ['END'],
  },
];

const OPENAI_RESPONSE = {
  id: 'chatcmpl-1',
  choices: [{ index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 3, completion_tokens: 2 },
};

const ANTHROPIC_RESPONSE = {
  id: 'msg_1',
  content: [{ type: 'text', text: 'pong' }],
  stop_reason: 'end_turn',
  usage: { input_tokens: 3, output_tokens: 2 },
};

function assertRequestConversions() {
  for (const body of ANTHROPIC_REQUESTS) {
    assert.deepEqual(
      current.protocol.anthropicToOpenAiRequest(body, 'm'),
      old.protocol.anthropicToOpenAiRequest(body, 'm'),
    );
  }
  for (const body of OPENAI_REQUESTS) {
    assert.deepEqual(
      current.protocol.openAiToAnthropicRequest(body, 'm'),
      old.protocol.openAiToAnthropicRequest(body, 'm'),
    );
  }
}

function assertResponseConversions() {
  assert.deepEqual(
    normalizeGeneratedIds(
      current.protocol.openAiResponseToAnthropic(OPENAI_RESPONSE, { model: 'm' }),
    ),
    normalizeGeneratedIds(old.protocol.openAiResponseToAnthropic(OPENAI_RESPONSE, { model: 'm' })),
  );
  assert.deepEqual(
    normalizeGeneratedIds(
      current.protocol.anthropicResponseToOpenAi(ANTHROPIC_RESPONSE, { model: 'm', created: 1 }),
    ),
    normalizeGeneratedIds(
      old.protocol.anthropicResponseToOpenAi(ANTHROPIC_RESPONSE, { model: 'm', created: 1 }),
    ),
  );
}

test('P5 协议：请求/响应转换与基线逐字段一致', () => {
  assertRequestConversions();
  assertResponseConversions();
});

test('P5 计费 B01-B16：金额、计费标记与未知费用零差异', () => {
  for (const item of CASES) {
    compareEstimate(item);
    if (item.expected !== undefined) {
      assert.equal(
        current.estimateRequestCost(estimateInput(item)).cost,
        item.expected,
        `金额差异：${item.id}`,
      );
    }
  }
});

test('P5 计费 B19：预算软/硬阈值阻断与告警标记一致', () => {
  recordBoth(2);
  assert.deepEqual(rows(newDb), rows(oldDb), '计数行差异');
  const input = { scopeType: 'aggregate', scopeId: 7, name: 'p5-agg', budget: BUDGET, now: NOW };
  assert.deepEqual(current.checkBudgetScope(input), old.checkBudgetScope(input));
  assert.equal(JSON.stringify(rows(newDb)), JSON.stringify(rows(oldDb)), '告警标记差异');
  const warn = { ...BUDGET, hardAction: 'warn' };
  assert.deepEqual(current.checkBudgetScope({ ...input, budget: warn }), null);
  assert.deepEqual(old.checkBudgetScope({ ...input, budget: warn }), null);
});

test('P5 计费 B20：并发重复计数、周期边界与 13 个月清理一致', () => {
  recordBoth(20);
  const beforeDay = Date.parse('2026-11-10T15:59:00.000Z');
  const afterDay = Date.parse('2026-11-10T16:00:00.000Z');
  recordBoth(1, beforeDay);
  recordBoth(1, afterDay);
  assert.deepEqual(rows(newDb), rows(oldDb), '计数行差异');
  const pruneAt = Date.parse('2027-12-10T04:00:00.000Z');
  assert.equal(current.pruneAiUsageCounters(pruneAt), old.pruneAiUsageCounters(pruneAt));
  assert.deepEqual(rows(newDb), rows(oldDb), '清理后计数行差异');
});
