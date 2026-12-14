/*
 * AC-05：50% 只做界面刻度提示，不改状态/不发通知；软阈值与 100% 语义不变。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { budgetAlertLevel, evaluateBudgetUsage } from '../src/shared/ai/budget-config.js';
import {
  DEFAULT_CHANNEL_EVENTS,
  NOTIFICATION_EVENTS,
} from '../src/modules/b3b/notifications/channels.js';

const BUDGET: Record<string, unknown> = {
  enabled: true,
  dailyTokens: 1000,
  dailyCost: null,
  softPercent: 80,
  hardAction: 'reject',
};

function statusAt(used: number, overrides: Record<string, unknown> = {}) {
  return evaluateBudgetUsage(
    { ...BUDGET, ...overrides },
    { tokens: used * 10, cost: 0, periodType: 'day' },
    { enforcement: true, tokenBudget: true },
  ).status;
}

test('49/50/79/80/99/100：50% 仍是正常，软阈值才接近上限，100% 才已超限', () => {
  assert.equal(statusAt(49), 'ok');
  assert.equal(statusAt(50), 'ok', '50% 只做刻度提示');
  assert.equal(statusAt(79), 'ok');
  assert.equal(statusAt(80), 'warn');
  assert.equal(statusAt(99), 'warn');
  assert.equal(statusAt(100), 'limit');
  assert.equal(statusAt(100, { hardAction: 'warn' }), 'warn', 'warn 动作保持接近上限');
});

test('软阈值 50：50% 进入接近上限（此时 50 是软告警而非提示档）', () => {
  assert.equal(statusAt(50, { softPercent: 50 }), 'warn');
  assert.equal(statusAt(49, { softPercent: 50 }), 'ok');
});

test('50% 不产生告警；软/硬告警级别不变', () => {
  const usage = (percent: number) => ({ tokens: percent * 10, cost: 0, periodType: 'day' });
  assert.equal(budgetAlertLevel(BUDGET, usage(50), { enforcement: true }), null);
  assert.equal(budgetAlertLevel(BUDGET, usage(79), { enforcement: true }), null);
  const soft = budgetAlertLevel(BUDGET, usage(80), { enforcement: true });
  const hard = budgetAlertLevel(BUDGET, usage(100), { enforcement: true });
  assert.ok(soft);
  assert.ok(hard);
  assert.equal(soft.level, 'soft');
  assert.equal(hard.level, 'hard');
  assert.equal(
    budgetAlertLevel({ ...BUDGET, enabled: false }, usage(100), { enforcement: true }),
    null,
    '未启用预算只展示不告警',
  );
});

test('事件清单仍 20 项、默认勾选仍 10 项且不含预测/采样事件', () => {
  assert.equal(NOTIFICATION_EVENTS.length, 20);
  assert.equal(DEFAULT_CHANNEL_EVENTS.length, 10);
  assert.equal(NOTIFICATION_EVENTS.includes('ai_budget_alert'), true);
  assert.equal(
    NOTIFICATION_EVENTS.some((event) => /predict|forecast|sampling|sample/.test(event)),
    false,
  );
});
