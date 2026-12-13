/*
 * AC-04：预算线性预测口径与边界；GET 只读、不写库/审计/通知。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { budgetPeriodRange } from '../src/shared/ai/budget-config.js';
import { computeBudgetPrediction } from '../src/shared/ai/budget-forecast.js';
import { closeB3c, createB3cApp, json } from './helpers/b3c-app.ts';
import { seedAggregate, seedUsageCounter } from './helpers/b3c-seed.ts';

const NOON = Date.parse('2026-12-15T04:00:00.000Z'); // 北京 12:00，日周期 50%
const DAY_RANGE = budgetPeriodRange('day', NOON);

type PredictOverrides = {
  budget?: unknown;
  usage?: unknown;
  periodType?: unknown;
  tokenBudget?: unknown;
  range?: unknown;
  now?: unknown;
};
type BudgetValue = {
  enabled: boolean;
  dailyTokens: number | null;
  monthlyTokens: number | null;
  dailyCost: number | null;
  monthlyCost: number | null;
  softPercent: number;
  hardAction: string;
};

function predict(overrides: PredictOverrides = {}) {
  return computeBudgetPrediction({
    budget: { dailyTokens: 1000, monthlyTokens: 10000, dailyCost: 10, monthlyCost: 100 },
    usage: { tokens: 400, cost: 0 },
    periodType: 'day',
    tokenBudget: true,
    range: DAY_RANGE,
    now: NOON,
    ...overrides,
  } as Parameters<typeof computeBudgetPrediction>[0]);
}

test('预测：日周期 50% / 已用 40% → 80.0%，不显示达到时间', () => {
  const result = predict();
  assert.equal(result.status, 'ok');
  assert.equal(result.percent, 80);
  assert.equal(result.projectedTokens, 800);
  assert.equal(result.limitAt, '');
  assert.equal(result.elapsedPercent, 50);
});

test('预测：已用 60% → 120.0%，允许 >100 并给出北京时间 20:00', () => {
  const result = predict({ usage: { tokens: 600, cost: 0 } });
  assert.equal(result.status, 'ok');
  assert.equal(result.percent, 120);
  assert.equal(result.projectedTokens, 1200);
  assert.equal(result.limitAt, '2026-12-15T12:00:00.000Z');
});

test('预测边界：<5% 不可用、0 用量、已耗尽、零额度、无适用限额', () => {
  const early = predict({ now: Date.parse('2026-12-14T17:00:00.000Z') }); // 北京 01:00，约 4.2%
  assert.equal(early.status, 'unavailable');
  assert.equal(early.percent, null);
  assert.equal(early.projectedTokens, null);
  assert.ok(early.elapsedPercent < 5);

  const five = predict({
    now: DAY_RANGE.startMs + Math.ceil(0.05 * (DAY_RANGE.resetAtMs - DAY_RANGE.startMs)),
  });
  assert.equal(five.status, 'ok');

  const zero = predict({ usage: { tokens: 0, cost: 0 } });
  assert.equal(zero.status, 'zero');
  assert.equal(zero.percent, 0);
  assert.equal(zero.limitAt, '');

  const exhausted = predict({ usage: { tokens: 1000, cost: 0 } });
  assert.equal(exhausted.status, 'exhausted');
  assert.equal(exhausted.percent, null);

  const zeroLimit = predict({ budget: { dailyTokens: 0 }, usage: { tokens: 0, cost: 0 } });
  assert.equal(zeroLimit.status, 'exhausted');

  const none = predict({ budget: {}, usage: { tokens: 1, cost: 0 } });
  assert.equal(none.status, 'none');
  assert.equal(none.percent, null);
});

test('预测适用指标：仅 token / 仅费用 / 非 token 计费', () => {
  const onlyToken = predict({
    budget: { dailyTokens: 1000 },
    usage: { tokens: 500, cost: 0 },
  });
  assert.equal(onlyToken.percent, 100);
  assert.equal(onlyToken.projectedCost, null);

  const onlyCost = predict({
    budget: { dailyCost: 10 },
    usage: { tokens: 0, cost: 6 },
  });
  assert.equal(onlyCost.percent, 120);
  assert.equal(onlyCost.projectedTokens, null);
  assert.equal(onlyCost.limitAt, '2026-12-15T12:00:00.000Z');

  const nonToken = predict({
    budget: { dailyTokens: 1000, dailyCost: 10 },
    usage: { tokens: 100000, cost: 2 },
    tokenBudget: false,
  });
  assert.equal(nonToken.percent, 40);
  assert.equal(nonToken.projectedTokens, null);
  assert.equal(nonToken.projectedCost, 4);
});

test('负值/损坏计数按 0 处理，不出现负数/NaN', () => {
  const result = predict({
    usage: { tokens: -5, cost: Number.NaN },
  });
  assert.equal(result.status, 'zero');
  assert.equal(result.percent, 0);
  assert.ok(Number.isFinite(result.projectedTokens));
});

test('周期切换：月初按新周期从 0 重算', () => {
  const monthRange = budgetPeriodRange('month', Date.parse('2026-12-01T00:00:00.000Z'));
  const result = computeBudgetPrediction({
    budget: { monthlyTokens: 1000 } as BudgetValue,
    usage: { tokens: 0, cost: 0 },
    periodType: 'month',
    tokenBudget: true,
    range: monthRange,
    now: monthRange.startMs,
  });
  assert.equal(result.status, 'unavailable');
  assert.equal(result.elapsedPercent, 0);
});

test('HTTP：用量响应附加 prediction，且 GET 不写计数/审计/设置', async (t) => {
  const ctx = await createB3cApp({ b3cClock: () => NOON });
  t.after(() => closeB3c(ctx));
  const aggregateId = seedAggregate(ctx.db, {
    name: '预测聚合',
    config: { budget: { enabled: true, dailyTokens: 1000, hardAction: 'reject' } },
  });
  seedUsageCounter(ctx.db, {
    scopeId: aggregateId,
    periodKey: budgetPeriodRange('day', NOON).key,
    values: { tokensIn: 600, tokensOut: 0 },
  });
  const snapshot = () => {
    const auditRow = ctx.db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get();
    assert.ok(auditRow);
    return {
      counters: ctx.db.prepare('SELECT * FROM ai_usage_counters').all(),
      audits: auditRow.n,
      settings: ctx.db.prepare('SELECT * FROM settings ORDER BY key').all(),
    };
  };
  const before = snapshot();
  const res = await ctx.request('GET', '/api/v1/ai/usage?scope=aggregate&period=day');
  assert.equal(res.statusCode, 200, res.payload);
  const row = json(res).data[0];
  assert.equal(row.percent, 60, '现有 percent 保持现口径');
  assert.equal(row.prediction.status, 'ok');
  assert.equal(row.prediction.percent, 120);
  assert.equal(row.prediction.projectedTokens, 1200);
  assert.equal(row.prediction.limitAt, '2026-12-15T12:00:00.000Z');
  assert.deepEqual(snapshot(), before, 'GET 不得写库');
});
