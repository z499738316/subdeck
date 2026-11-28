import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-budget-test-'));
process.env.DATA_DIR = dataDir;

const {
  db,
  insertResource,
  setSetting,
} = await import('../src/db.js');
const { insertAggregate } = await import('../src/aggregates.js');
const { encryptSecret } = await import('../src/infra/crypto.js');
const {
  budgetBlockMessage,
  budgetHttpError,
  checkBudgetScope,
  estimateRequestCost,
  getAiUsageReport,
  getBudgetUsage,
  pruneAiUsageCounters,
  readAiBudgetEnforcement,
  recordAiUsage,
} = await import('../src/modules/ai-gateway/usage/index.js');
const { normalizeAiBudget } = await import('../src/shared/ai/budget-config.js');
const { aiModelRows } = await import('../src/shared/ai/models.js');
const {
  createChannel,
  waitForNotificationsIdle,
} = await import('../src/notifications.js');
const { startFakeServer, sendJson } = await import('./helpers/fake-http-server.js');

const MODEL_KEY = 'sk-budget-unit-test-key-0001';
let sequence = 0;

function modelBudget(overrides = {}) {
  return normalizeAiBudget({ enabled: true, ...overrides }).value;
}

function makeModel({ budget = null, pricing = null, rowPricing = null, name = '预算模型' } = {}) {
  sequence += 1;
  const mapping = `budget-model-${sequence}`;
  const models = rowPricing
    ? [
        {
          model: 'claude-test',
          mappings: [mapping],
          enabled: true,
          type: 'chat',
          endpoints: [{ name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
          pricing: rowPricing,
        },
      ]
    : undefined;
  return insertResource({
    slug: `budget-model-${sequence}`,
    name,
    kind: 'ai_model',
    behavior: '',
    format: '',
    interval: 0,
    description: '',
    content: '',
    ai: {
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      model: mapping,
      auth: 'bearer',
      allowPrivate: false,
      keyStrategy: 'rotate',
      budget,
      pricing,
      models,
    },
    aiKeyCipher: encryptSecret(MODEL_KEY),
    enabled: true,
  });
}

function makeAggregate({ budget = null, name = '预算聚合' } = {}) {
  sequence += 1;
  return insertAggregate({
    slug: `budget-agg-${sequence}`,
    name,
    kind: 'ai',
    collection: '',
    ruleIds: [],
    rulePolicies: {},
    options: {},
    config: { modelIds: [], strategy: 'auto', failover: true, budget },
    enabled: true,
  });
}

function usage(overrides = {}) {
  return {
    inputTokens: 10,
    outputTokens: 20,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    ...overrides,
  };
}

function counter(scopeType, scopeId, periodType, periodKey) {
  return db
    .prepare(
      `SELECT * FROM ai_usage_counters
       WHERE scope_type = ? AND scope_id = ? AND period_type = ? AND period_key = ?`
    )
    .get(scopeType, scopeId, periodType, periodKey);
}

test.beforeEach(() => {
  db.exec('DELETE FROM ai_usage_counters');
  db.exec('DELETE FROM ai_upstream_keys');
  db.exec('DELETE FROM resources');
  db.exec('DELETE FROM aggregates');
  db.exec('DELETE FROM notification_channels');
  db.exec('DELETE FROM notification_deliveries');
  db.exec('DELETE FROM notification_event_state');
  setSetting('ai_budget_enforcement', '1');
});

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('未配置预算：不检查、不告警，计数仍按聚合/模型两级记录', () => {
  const model = makeModel();
  const aggregate = makeAggregate();

  assert.equal(checkBudgetScope({
    scopeType: 'aggregate',
    scopeId: aggregate.id,
    name: aggregate.name,
    budget: aggregate.config.budget,
  }), null);

  recordAiUsage({
    aggregate,
    resource: model,
    usage: usage({ inputTokens: 11, outputTokens: 22 }),
  });

  const dayAggregate = counter(
    'aggregate',
    aggregate.id,
    'day',
    getBudgetUsage('aggregate', aggregate.id, 'day').periodKey
  );
  assert.ok(dayAggregate);
  const dayModel = counter(
    'model',
    model.id,
    'day',
    getBudgetUsage('model', model.id, 'day').periodKey
  );
  assert.equal(Number(dayModel.tokens_in), 11);
  assert.equal(Number(dayModel.tokens_out), 22);
  assert.equal(Number(dayModel.requests), 1);

  // 统计页只列出已配置预算的作用域；未配置时为空态，不伪造 0 上限。
  const report = getAiUsageReport({ scope: 'aggregate', period: 'day' });
  assert.deepEqual(report.items, []);
  assert.equal(report.enforcement, true);
  assert.equal(report.scope, 'aggregate');

  const modelReport = getAiUsageReport({ scope: 'model', period: 'day' });
  assert.deepEqual(modelReport.items, []);
});

test('聚合硬限额：达到后返回 429 描述（含 Retry-After ≤86400 与 resetAt），全局关闭后立即放行', () => {
  const aggregate = makeAggregate({ budget: modelBudget({ dailyTokens: 10 }) });
  const model = makeModel();

  recordAiUsage({ aggregate, resource: model, usage: usage({ inputTokens: 4, outputTokens: 6 }) });
  const block = checkBudgetScope({
    scopeType: 'aggregate',
    scopeId: aggregate.id,
    name: aggregate.name,
    budget: aggregate.config.budget,
  });
  assert.ok(block);
  assert.equal(block.scopeType, 'aggregate');
  assert.equal(block.periodType, 'day');
  assert.equal(block.metric, 'tokens');
  assert.equal(block.used, 10);
  assert.equal(block.limit, 10);
  assert.ok(block.retryAfter >= 1 && block.retryAfter <= 86400);
  assert.ok(Date.parse(block.resetAt) > Date.now());
  assert.match(budgetBlockMessage(block), /聚合预算已达上限/);
  assert.match(budgetBlockMessage(block), /北京时间/);

  const error = budgetHttpError(block);
  assert.equal(error.status, 429);
  assert.equal(error.extra.code, 'ai_budget_exceeded');
  assert.equal(error.extra.headers['Retry-After'], String(block.retryAfter));
  assert.equal(error.extra.error.resetAt, block.resetAt);
  assert.equal(error.extra.error.retryAfter, block.retryAfter);

  // 关掉全局执行：请求继续、不发告警；用量计数不受影响。
  setSetting('ai_budget_enforcement', '0');
  assert.equal(readAiBudgetEnforcement(), false);
  assert.equal(
    checkBudgetScope({
      scopeType: 'aggregate',
      scopeId: aggregate.id,
      name: aggregate.name,
      budget: aggregate.config.budget,
    }),
    null
  );

  // 重新打开后立刻恢复拦截，无需等待缓存/重启。
  setSetting('ai_budget_enforcement', '1');
  assert.ok(
    checkBudgetScope({
      scopeType: 'aggregate',
      scopeId: aggregate.id,
      name: aggregate.name,
      budget: aggregate.config.budget,
    })
  );

  // 计数仍在，且关闭期间不清零。
  const dayUsage = getBudgetUsage('aggregate', aggregate.id, 'day');
  assert.equal(dayUsage.tokens, 10);
});

test('模型硬限额独立于聚合；warn 模式只告警不拒绝', () => {
  const model = makeModel({
    budget: modelBudget({ dailyTokens: 0, hardAction: 'warn' }),
  });
  const aggregate = makeAggregate();

  // 0 额度即硬限额，但 warn 模式不返回阻断。
  const warnBlock = checkBudgetScope({
    scopeType: 'model',
    scopeId: model.id,
    name: model.name,
    budget: model.ai.budget,
  });
  assert.equal(warnBlock, null);

  recordAiUsage({ aggregate, resource: model, usage: usage({ inputTokens: 1 }) });

  const hardModel = makeModel({
    budget: modelBudget({ monthlyTokens: 5 }),
  });
  recordAiUsage({ aggregate, resource: hardModel, usage: usage({ inputTokens: 5 }) });
  const block = checkBudgetScope({
    scopeType: 'model',
    scopeId: hardModel.id,
    name: hardModel.name,
    budget: hardModel.ai.budget,
  });
  assert.ok(block);
  assert.equal(block.scopeType, 'model');
  assert.equal(block.periodType, 'month');

  // 聚合没有预算，因此聚合检查始终为空。
  assert.equal(
    checkBudgetScope({
      scopeType: 'aggregate',
      scopeId: aggregate.id,
      name: aggregate.name,
      budget: aggregate.config.budget,
    }),
    null
  );
});

async function assertBudgetAlertThrottled(server) {
  createChannel({
    name: '预算告警 Webhook',
      type: 'webhook',
      events: ['ai_budget_alert'],
      enabled: true,
      allowPrivate: true,
      url: `${server.url}/hook`,
    });

    const aggregate = makeAggregate({
      budget: modelBudget({ dailyTokens: 10, softPercent: 50 }),
    });
    const model = makeModel();

    recordAiUsage({
      aggregate,
      resource: model,
      usage: usage({ inputTokens: 5, outputTokens: 0 }),
    });
    await waitForNotificationsIdle();

    assert.equal(server.requests.length, 1);
    const payload = JSON.parse(server.requests[0].body);
    const text = `${payload.title} ${payload.message}`;
    assert.match(text, /聚合/);
    assert.match(text, /预算/);
    assert.ok(!text.includes(MODEL_KEY));
    assert.ok(!text.includes('sk-'));

    const rowAfterFirst = counter(
      'aggregate',
      aggregate.id,
      'day',
      getBudgetUsage('aggregate', aggregate.id, 'day').periodKey
    );
    assert.ok(rowAfterFirst.soft_alert_at);

    // 同周期再次触发软阈值，不应重复发送。
    recordAiUsage({
      aggregate,
      resource: model,
      usage: usage({ inputTokens: 1, outputTokens: 0 }),
    });
    await waitForNotificationsIdle();
    assert.equal(server.requests.length, 1);
    const rowAfterSecond = counter(
      'aggregate',
      aggregate.id,
      'day',
      getBudgetUsage('aggregate', aggregate.id, 'day').periodKey
    );
    assert.equal(rowAfterSecond.soft_alert_at, rowAfterFirst.soft_alert_at);

    // 报告里能读到最近告警时间，供统计页展示。
    const report = getAiUsageReport({ scope: 'aggregate', period: 'day' });
    assert.equal(report.items.length, 1);
    assert.equal(report.items[0].lastAlertAt, rowAfterFirst.soft_alert_at);
}

test('告警每作用域每周期最多一次，正文不含密钥和提示词', async () => {
  const server = await startFakeServer((req, res) => sendJson(res, 200, { ok: true }));
  try {
    await assertBudgetAlertThrottled(server);
  } finally {
    await server.close();
  }
});

test('零额度在首次计数前命中硬限额：仍写一次告警标记', () => {
  const aggregate = makeAggregate({
    budget: modelBudget({ dailyTokens: 0 }),
  });
  const block = checkBudgetScope({
    scopeType: 'aggregate',
    scopeId: aggregate.id,
    name: aggregate.name,
    budget: aggregate.config.budget,
  });
  assert.ok(block);
  const periodKey = getBudgetUsage('aggregate', aggregate.id, 'day').periodKey;
  const row = counter('aggregate', aggregate.id, 'day', periodKey);
  assert.ok(row.hard_alert_at);
  const firstAt = row.hard_alert_at;

  assert.ok(
    checkBudgetScope({
      scopeType: 'aggregate',
      scopeId: aggregate.id,
      name: aggregate.name,
      budget: aggregate.config.budget,
    })
  );
  assert.equal(
    counter('aggregate', aggregate.id, 'day', periodKey).hard_alert_at,
    firstAt,
    '同一周期硬告警最多一次'
  );
});

test('全局开关关闭时不发预算告警，但计数继续；重新打开后状态为 warn/limit', () => {
  const aggregate = makeAggregate({
    budget: modelBudget({ dailyTokens: 10, softPercent: 50 }),
  });
  const model = makeModel();
  setSetting('ai_budget_enforcement', '0');

  recordAiUsage({
    aggregate,
    resource: model,
    usage: usage({ inputTokens: 10, outputTokens: 0 }),
  });

  const row = counter(
    'aggregate',
    aggregate.id,
    'day',
    getBudgetUsage('aggregate', aggregate.id, 'day').periodKey
  );
  assert.equal(Number(row.tokens_in), 10);
  assert.equal(row.soft_alert_at, null);
  assert.equal(row.hard_alert_at, null);

  const paused = getAiUsageReport({ scope: 'aggregate', period: 'day' });
  assert.equal(paused.enforcement, false);
  assert.equal(paused.items[0].status, 'paused');
  assert.equal(paused.items[0].tokens, 10);

  setSetting('ai_budget_enforcement', '1');
  const resumed = getAiUsageReport({ scope: 'aggregate', period: 'day' });
  assert.equal(resumed.enforcement, true);
  assert.equal(resumed.items[0].status, 'limit');
});

test('费用未知只标记不计费，不产生虚假拦截', () => {
  const model = makeModel({
    budget: modelBudget({ dailyCost: 1 }),
  });
  const aggregate = makeAggregate();

  recordAiUsage({ aggregate, resource: model, usage: usage({ inputTokens: 1000 }) });

  const usageRow = getBudgetUsage('model', model.id, 'day');
  assert.equal(usageRow.cost, 0);
  assert.equal(usageRow.costUnknown, 1);
  assert.equal(usageRow.billableRequests, 0);
  assert.equal(
    checkBudgetScope({
      scopeType: 'model',
      scopeId: model.id,
      name: model.name,
      budget: model.ai.budget,
    }),
    null
  );

  const report = getAiUsageReport({ scope: 'model', period: 'day' });
  assert.equal(report.items[0].cost, 0);
  assert.equal(report.items[0].costUnknown, 1);
  assert.equal(report.items[0].status, 'ok');
});

test('费用估算：未配置计费为未知；按次/表达式失败也标记未知', () => {
  const plain = makeModel();
  assert.deepEqual(estimateRequestCost({ resource: plain, usage: usage() }), {
    cost: null,
    billable: false,
    costUnknown: true,
  });

  const perRequest = makeModel({
    rowPricing: { configured: true, mode: 'per_request', request: 0.01 },
  });
  assert.equal(
    estimateRequestCost({
      resource: perRequest,
      row: aiModelRows(perRequest.ai)[0],
      usage: usage(),
    }).cost,
    0.01
  );

  const brokenExpression = makeModel({
    rowPricing: { configured: true, mode: 'expression', expression: 'input *' },
  });
  const broken = estimateRequestCost({
    resource: brokenExpression,
    row: aiModelRows(brokenExpression.ai)[0],
    usage: usage(),
  });
  assert.equal(broken.cost, null);
  assert.equal(broken.billable, true);
  assert.equal(broken.costUnknown, true);
});

test('计数清理只删除 13 个月前的周期行；查询结果保留日/月键', () => {
  const now = Date.parse('2026-11-07T04:00:00Z');
  const model = makeModel({ budget: modelBudget({ dailyTokens: 100 }) });
  const dayKey = '2025-09-01';
  const recentKey = '2026-11-07';
  const insert = db.prepare(
    `INSERT INTO ai_usage_counters
       (scope_type, scope_id, period_type, period_key, tokens_in, tokens_out,
        requests, billable_requests, cost, cost_unknown, updated_at)
     VALUES ('model', ?, 'day', ?, 1, 1, 1, 0, 0, 0, '2026-01-01T00:00:00.000Z')`
  );
  insert.run(model.id, dayKey);
  insert.run(model.id, recentKey);
  insert.run(model.id, '2026-10-01');

  const removed = pruneAiUsageCounters(now);
  assert.equal(removed, 1);
  assert.equal(counter('model', model.id, 'day', dayKey), undefined);
  assert.ok(counter('model', model.id, 'day', '2026-10-01'));
  assert.ok(counter('model', model.id, 'day', recentKey));

  const usageNow = getBudgetUsage('model', model.id, 'day', now);
  assert.equal(usageNow.periodKey, '2026-11-07');
  assert.equal(usageNow.tokens, 2);
});

function assertDailyBudgetReset() {
  const dayModel = makeModel({
    budget: modelBudget({ dailyTokens: 10, monthlyTokens: 1000 }),
  });
  const dayAggregate = makeAggregate();
  const beforeDay = Date.parse('2026-03-01T15:59:00Z'); // 2026-03-01 23:59 北京
  recordAiUsage({
    aggregate: dayAggregate,
    resource: dayModel,
    usage: usage({ inputTokens: 6, outputTokens: 4 }),
    now: beforeDay,
  });
  assert.equal(getBudgetUsage('model', dayModel.id, 'day', beforeDay).periodKey, '2026-03-01');
  assert.equal(getBudgetUsage('model', dayModel.id, 'day', beforeDay).tokens, 10);
  assert.ok(
    checkBudgetScope({
      scopeType: 'model',
      scopeId: dayModel.id,
      name: dayModel.name,
      budget: dayModel.ai.budget,
      now: beforeDay,
    })
  );

  const afterDay = Date.parse('2026-03-01T16:00:00Z'); // 2026-03-02 00:00 北京
  assert.equal(getBudgetUsage('model', dayModel.id, 'day', afterDay).periodKey, '2026-03-02');
  assert.equal(getBudgetUsage('model', dayModel.id, 'day', afterDay).tokens, 0);
  assert.equal(
    checkBudgetScope({
      scopeType: 'model',
      scopeId: dayModel.id,
      name: dayModel.name,
      budget: dayModel.ai.budget,
      now: afterDay,
    }),
    null
  );
  recordAiUsage({
    aggregate: dayAggregate,
    resource: dayModel,
    usage: usage({ inputTokens: 1, outputTokens: 2 }),
    now: afterDay,
  });
  assert.equal(getBudgetUsage('model', dayModel.id, 'day', afterDay).tokens, 3);
  assert.equal(
    Number(counter('model', dayModel.id, 'day', '2026-03-01').tokens_in),
    6,
    '旧周期行必须保留'
  );
}

function assertMonthlyBudgetReset() {
  const monthModel = makeModel({
    budget: modelBudget({ monthlyTokens: 10 }),
  });
  const monthAggregate = makeAggregate();
  const beforeMonth = Date.parse('2026-03-31T15:59:00Z'); // 2026-03-31 23:59 北京
  recordAiUsage({
    aggregate: monthAggregate,
    resource: monthModel,
    usage: usage({ inputTokens: 6, outputTokens: 4 }),
    now: beforeMonth,
  });
  assert.equal(getBudgetUsage('model', monthModel.id, 'month', beforeMonth).periodKey, '2026-03');
  assert.ok(
    checkBudgetScope({
      scopeType: 'model',
      scopeId: monthModel.id,
      name: monthModel.name,
      budget: monthModel.ai.budget,
      now: beforeMonth,
    })
  );

  const afterMonth = Date.parse('2026-03-31T16:00:00Z'); // 2026-04-01 00:00 北京
  assert.equal(getBudgetUsage('model', monthModel.id, 'month', afterMonth).periodKey, '2026-04');
  assert.equal(getBudgetUsage('model', monthModel.id, 'month', afterMonth).tokens, 0);
  assert.equal(
    checkBudgetScope({
      scopeType: 'model',
      scopeId: monthModel.id,
      name: monthModel.name,
      budget: monthModel.ai.budget,
      now: afterMonth,
    }),
    null
  );
  recordAiUsage({
    aggregate: monthAggregate,
    resource: monthModel,
    usage: usage({ inputTokens: 2, outputTokens: 2 }),
    now: afterMonth,
  });
  assert.equal(getBudgetUsage('model', monthModel.id, 'month', afterMonth).tokens, 4);
  assert.equal(
    Number(counter('model', monthModel.id, 'month', '2026-03').tokens_in),
    6,
    '旧月份行必须保留'
  );
}

test('北京时间跨日/跨月惰性重置：新周期从 0 开始，旧周期行保留', () => {
  assertDailyBudgetReset();
  assertMonthlyBudgetReset();
});
