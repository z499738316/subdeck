import assert from 'node:assert/strict';
import test from 'node:test';

import {
  beijingDayKey,
  beijingMonthKey,
  budgetAlertLevel,
  budgetHasConfig,
  budgetIsActive,
  budgetPeriodKey,
  budgetPeriodRange,
  budgetRetryAfterSeconds,
  evaluateBudgetUsage,
  parseAiBudget,
  serializeAiBudget,
  normalizeAiBudget,
} from '../src/shared/ai/budget-config.js';

/* 北京时间固定 UTC+8，以下时间点都不依赖运行环境 TZ。 */

test('北京自然日/月边界：23:59:59 与 00:00:00，月末与月初', () => {
  // 2026-03-01 23:59:59 北京时间 = 2026-03-01T15:59:59Z
  const beforeDay = Date.parse('2026-03-01T15:59:59Z');
  assert.equal(beijingDayKey(beforeDay), '2026-03-01');
  assert.equal(beijingMonthKey(beforeDay), '2026-03');
  assert.equal(budgetPeriodKey('day', beforeDay), '2026-03-01');

  // 2026-03-02 00:00:00 北京时间
  const afterDay = Date.parse('2026-03-01T16:00:00Z');
  assert.equal(beijingDayKey(afterDay), '2026-03-02');
  assert.equal(budgetPeriodKey('day', afterDay), '2026-03-02');
  assert.equal(beijingMonthKey(afterDay), '2026-03');

  // 2026-03-31 23:59:59 北京时间 → 2026-04-01 00:00:00
  const beforeMonth = Date.parse('2026-03-31T15:59:59Z');
  const afterMonth = Date.parse('2026-03-31T16:00:00Z');
  assert.equal(beijingMonthKey(beforeMonth), '2026-03');
  assert.equal(beijingMonthKey(afterMonth), '2026-04');
  assert.equal(budgetPeriodKey('day', afterMonth), '2026-04-01');

  // 2 月 28 日 → 3 月 1 日（非闰年）
  assert.equal(beijingDayKey(Date.parse('2027-02-28T16:00:00Z')), '2027-03-01');
});

test('预算周期重置时间与 Retry-After：到下一个北京时间边界，且不超过 86400 秒', () => {
  const dayRange = budgetPeriodRange('day', Date.parse('2026-03-01T15:59:00Z'));
  assert.equal(dayRange.key, '2026-03-01');
  assert.equal(dayRange.resetAtMs, Date.parse('2026-03-01T16:00:00Z'));
  assert.equal(budgetRetryAfterSeconds(dayRange.resetAtMs, Date.parse('2026-03-01T15:59:00Z')), 60);

  const monthRange = budgetPeriodRange('month', Date.parse('2026-03-31T15:59:59Z'));
  assert.equal(monthRange.key, '2026-03');
  assert.equal(monthRange.resetAtMs, Date.parse('2026-03-31T16:00:00Z'));

  // 从 1 月 1 日 00:00 算到 2 月 1 日 00:00 最多 31 天，但接口上限固定 86400。
  const retry = budgetRetryAfterSeconds(
    Date.parse('2026-02-01T00:00:00+08:00'),
    Date.parse('2026-01-01T00:00:00+08:00'),
  );
  assert.equal(retry, 86400);
  assert.ok(retry >= 1);
});

test('预算归一化：空值不限、0 合法、非法范围报错', () => {
  const empty = normalizeAiBudget({});
  assert.deepEqual(empty.errors, []);
  assert.equal(empty.value.enabled, false);
  assert.equal(empty.value.dailyTokens, null);
  assert.equal(empty.value.softPercent, 80);
  assert.equal(empty.value.hardAction, 'reject');
  assert.equal(budgetHasConfig(empty.value), false);
  assert.equal(budgetIsActive(empty.value), false);
  assert.equal(serializeAiBudget(empty.value), '');

  const zero = normalizeAiBudget({
    enabled: true,
    dailyTokens: 0,
    monthlyCost: 0,
    softPercent: 50,
    hardAction: 'warn',
  });
  assert.deepEqual(zero.errors, []);
  assert.equal(zero.value.dailyTokens, 0);
  assert.equal(zero.value.monthlyCost, 0);
  assert.equal(zero.value.softPercent, 50);
  assert.equal(zero.value.hardAction, 'warn');
  assert.equal(budgetIsActive(zero.value), true);
  assert.equal(budgetHasConfig(zero.value), true);

  assert.ok(normalizeAiBudget({ dailyTokens: -1 }).errors.length);
  assert.ok(normalizeAiBudget({ dailyTokens: 1.5 }).errors.length);
  assert.ok(normalizeAiBudget({ dailyCost: -0.1 }).errors.length);
  assert.ok(normalizeAiBudget({ dailyCost: 1.1234567 }).errors.length);
  assert.ok(normalizeAiBudget({ softPercent: 49 }).errors.length);
  assert.ok(normalizeAiBudget({ softPercent: 96 }).errors.length);
  assert.ok(normalizeAiBudget({ hardAction: 'pause' }).errors.length);

  // 读取旧数据/损坏 JSON 时静默回落，不抛错。
  assert.equal(parseAiBudget('not-json').enabled, false);
  assert.equal(parseAiBudget('{"enabled":true,"dailyTokens":100}').dailyTokens, 100);
});

const INVALID_STRICT_BUDGET_INPUTS: Array<Record<string, unknown>> = [
  { dailyTokens: true },
  { dailyTokens: false },
  { dailyTokens: {} },
  { dailyTokens: [] },
  { dailyTokens: '0x10' },
  { dailyTokens: '1e3' },
  { dailyTokens: '1.5' },
  { monthlyTokens: Number.NaN },
  { monthlyTokens: Number.POSITIVE_INFINITY },
  { dailyCost: true },
  { dailyCost: {} },
  { dailyCost: [] },
  { dailyCost: '0x10' },
  { dailyCost: '1e3' },
  { dailyCost: 1e-7 },
  { dailyCost: 1.1234567 },
  { dailyCost: '1.1234567' },
  { monthlyCost: Number.NEGATIVE_INFINITY },
  { softPercent: true },
  { softPercent: '0x32' },
  { softPercent: [] },
  { hardAction: ['warn'] },
  { hardAction: {} },
  { hardAction: true },
];

test('预算严格校验：拒绝布尔/对象/数组/hex/指数/NaN/Infinity 与超 6 位小数', () => {
  for (const input of INVALID_STRICT_BUDGET_INPUTS) {
    const result = normalizeAiBudget(input);
    assert.ok(result.errors.length > 0, JSON.stringify(input));
  }

  const boundary = normalizeAiBudget({
    enabled: true,
    dailyTokens: '0',
    monthlyTokens: 1_000_000_000_000,
    dailyCost: '12.340000',
    monthlyCost: 0.123456,
    softPercent: 50,
    hardAction: 'warn',
  });
  assert.deepEqual(boundary.errors, []);
  assert.equal(boundary.value.dailyTokens, 0);
  assert.equal(boundary.value.monthlyTokens, 1_000_000_000_000);
  assert.equal(boundary.value.dailyCost, 12.34);
  assert.equal(boundary.value.monthlyCost, 0.123456);
  assert.equal(boundary.value.softPercent, 50);
  assert.equal(boundary.value.hardAction, 'warn');
  assert.deepEqual(normalizeAiBudget({ dailyCost: '1.1234560' }).errors, []);
  assert.deepEqual(normalizeAiBudget({ dailyTokens: '12.0' }).errors, []);
  assert.ok(normalizeAiBudget({ softPercent: 95 }).errors.length === 0);
  assert.ok(normalizeAiBudget({ softPercent: 50 }).errors.length === 0);

  for (const input of [null, [], true, 1, 'x']) {
    assert.ok(normalizeAiBudget(input).errors.length > 0, String(input));
  }
  // strict=false 读取旧数据/损坏数据仍容错，不报错。
  assert.deepEqual(normalizeAiBudget('bad', { strict: false }).errors, []);
  assert.equal(
    normalizeAiBudget({ dailyTokens: true, dailyCost: '0x10' }, { strict: false }).value
      .dailyTokens,
    null,
  );
  assert.equal(
    normalizeAiBudget({ dailyTokens: true, dailyCost: '0x10' }, { strict: false }).value.dailyCost,
    null,
  );
});

function seedBudgetEvaluation() {
  const budget = normalizeAiBudget({
    enabled: true,
    dailyTokens: 1000,
    dailyCost: 10,
    softPercent: 80,
  }).value;

  const soft = evaluateBudgetUsage(budget, {
    tokens: 800,
    cost: 1,
    costUnknown: 0,
    periodType: 'day',
  });
  assert.equal(soft.active, true);
  assert.equal(soft.status, 'warn');
  assert.equal(soft.percent, 80);

  const hard = evaluateBudgetUsage(budget, {
    tokens: 1001,
    cost: 1,
    costUnknown: 0,
    periodType: 'day',
  });
  assert.equal(hard.status, 'limit');
  assert.equal(hard.exhausted, true);

  // 费用未知：cost=0，不因费用误拦截；token 仍可触发限额。
  const unknown = evaluateBudgetUsage(budget, {
    tokens: 100,
    cost: 0,
    costUnknown: 5,
    periodType: 'day',
  });
  assert.equal(unknown.status, 'ok');
  assert.equal(unknown.costUnknown, 5);

  const zeroBudget = normalizeAiBudget({ enabled: true, dailyTokens: 0 }).value;
  const zero = evaluateBudgetUsage(zeroBudget, { tokens: 0, cost: 0, periodType: 'day' });
  assert.equal(zero.status, 'limit');
  assert.equal(zero.exhausted, true);
  return budget;
}

function assertBudgetThresholds(budget: unknown) {
  // warn 模式与全局关闭只影响执行，不影响用量结果展示。
  const alert = budgetAlertLevel(
    budget,
    { tokens: 900, cost: 0, periodType: 'day' },
    { enforcement: true },
  );
  assert.ok(alert);
  assert.equal(alert.level, 'soft');
  assert.equal(
    budgetAlertLevel(budget, { tokens: 900, cost: 0, periodType: 'day' }, { enforcement: false }),
    null,
  );

  // 月窗口只受月上限约束；日字段不参与。
  const monthBudget = normalizeAiBudget({ enabled: true, monthlyTokens: 10 }).value;
  assert.equal(
    evaluateBudgetUsage(monthBudget, {
      tokens: 11,
      cost: 0,
      periodType: 'month',
    }).status,
    'limit',
  );
  assert.equal(
    evaluateBudgetUsage(monthBudget, {
      tokens: 11,
      cost: 0,
      periodType: 'day',
    }).status,
    'ok',
  );
}

test('预算评估：软阈值、硬限额、0 额度与费用未知不计入', () => {
  assertBudgetThresholds(seedBudgetEvaluation());
});
