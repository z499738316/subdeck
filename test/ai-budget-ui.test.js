import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  aiBudgetPanelHtml,
  aiBudgetUsageCardHtml,
  budgetFieldsHtml,
  budgetHasConfigUi,
  budgetUsagePreviewHtml,
  zeroQuotaChanges,
} from '../public/js/ai-budget.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
const stats = fs.readFileSync(path.join(root, 'public/js/stats.js'), 'utf8');
const api = fs.readFileSync(path.join(root, 'public/js/api.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/css/app.css'), 'utf8');
const budgetUi = fs.readFileSync(path.join(root, 'public/js/ai-budget.js'), 'utf8');

test('前端静态契约：模型/聚合/设置/统计页均已接入预算与上游密钥', () => {
  for (const hook of [
    'aiBudgetPanelHtml(ai)',
    'mountAiBudgetPanel',
    'budgetFieldsHtml',
    'confirmZeroQuota',
    'zeroQuotaChanges',
    'keyStrategy',
    'budget: budgetFields.budget',
    "id=\"agg-ai-budget\"",
    'budgetFieldsHtml(\'agg-ai-budget\'',
    "state.settingsFocus === 'ai-budget'",
    'ai-budget-enforcement',
    'aiBudgetEnforcement',
  ]) {
    assert.ok(app.includes(hook), `app.js 缺少 ${hook}`);
  }
  for (const hook of [
    'aiBudgetUsageCardHtml',
    'mountAiBudgetUsageCard',
    'resource.ai_budget_update',
    'resource.ai_upstream_key_create',
    'aggregate.ai_budget_update',
  ]) {
    assert.ok(stats.includes(hook), `stats.js 缺少 ${hook}`);
  }
  for (const hook of [
    'resourceAiBudget',
    'updateResourceAiBudget',
    'resourceUpstreamKeys',
    'createResourceUpstreamKey',
    'updateResourceUpstreamKey',
    'deleteResourceUpstreamKey',
    'aggregateAiBudget',
    'updateAggregateAiBudget',
    'aiUsage:',
  ]) {
    assert.ok(api.includes(hook), `api.js 缺少 ${hook}`);
  }
  for (const hook of [
    '.ai-budget-panel',
    '.budget-tabs',
    '.upstream-key-row',
    '.ai-budget-usage-card',
    '.ai-budget-switches',
    '.ai-budget-empty',
    '.ai-budget-paused',
  ]) {
    assert.ok(css.includes(hook), `app.css 缺少 ${hook}`);
  }
  // 已保存的 key 只展示掩码，不提供再次回显完整密钥的入口。
  assert.ok(!budgetUi.includes('data-key-reveal'));
  assert.ok(!budgetUi.includes('revealAiKey'));
  assert.ok(budgetUi.includes('列表只显示掩码'));
});

test('预算表单：空值不限、0 合法、软阈值/硬动作默认值与回显', () => {
  const empty = budgetFieldsHtml('model', null);
  assert.ok(empty.includes('data-budget-field="enabled"'));
  assert.ok(empty.includes('data-testid="budget-enabled"'));
  assert.ok(empty.includes('data-budget-field="dailyTokens"'));
  assert.ok(empty.includes('data-budget-field="monthlyTokens"'));
  assert.ok(empty.includes('data-budget-field="dailyCost"'));
  assert.ok(empty.includes('data-budget-field="monthlyCost"'));
  assert.ok(empty.includes('value="80"'));
  assert.ok(empty.includes('<option value="reject" selected>'));
  assert.ok(empty.includes('留空不限'));

  const configured = budgetFieldsHtml('model', {
    enabled: true,
    dailyTokens: 0,
    monthlyCost: 12.5,
    softPercent: 60,
    hardAction: 'warn',
  });
  assert.ok(configured.includes('data-testid="budget-enabled" checked'));
  assert.match(configured, /data-budget-field="dailyTokens"[^>]*value="0"/);
  assert.match(configured, /data-budget-field="monthlyCost"[^>]*value="12.5"/);
  assert.ok(configured.includes('value="60"'));
  assert.ok(configured.includes('<option value="warn" selected>'));

  assert.equal(budgetHasConfigUi(null), false);
  assert.equal(budgetHasConfigUi({}), false);
  assert.equal(budgetHasConfigUi({ enabled: false }), false);
  assert.equal(budgetHasConfigUi({ enabled: true }), true);
  assert.equal(budgetHasConfigUi({ enabled: false, dailyTokens: 0 }), true);
});

test('零额度二次确认：只有从非 0 变成 0 才提示', () => {
  assert.deepEqual(zeroQuotaChanges({}, { dailyTokens: 0 }), ['日 token']);
  assert.deepEqual(
    zeroQuotaChanges({ dailyTokens: 100, monthlyCost: 5 }, { dailyTokens: 0, monthlyCost: 0 }),
    ['日 token', '月费用']
  );
  assert.deepEqual(zeroQuotaChanges({ dailyTokens: 0 }, { dailyTokens: 0 }), []);
  assert.deepEqual(zeroQuotaChanges({ dailyTokens: 100 }, { dailyTokens: 50 }), []);
  assert.deepEqual(zeroQuotaChanges({}, { dailyTokens: null }), []);
});

test('用量预览与统计页卡片：空态不显示 0 上限，费用未知单独标记', () => {
  const empty = budgetUsagePreviewHtml(null);
  assert.match(empty, /暂不可用/);

  const preview = budgetUsagePreviewHtml(
    {
      day: { tokens: 1234, cost: 0.5, costUnknown: 2 },
      month: { tokens: 9999, cost: 1, costUnknown: 0 },
    },
    { enabled: true, dailyTokens: 10000, monthlyTokens: null, dailyCost: 5 }
  );
  assert.match(preview, /今日/);
  assert.match(preview, /本月/);
  assert.match(preview, /1,234 \/ 10,000（12.3%）/);
  assert.match(preview, /月.*（未设上限）/);
  assert.match(preview, /费用未知 2 次/);
  assert.match(
    budgetUsagePreviewHtml({ day: {}, month: {} }, { enabled: false }),
    /未启用预算，不会拦截请求/
  );

  const card = aiBudgetUsageCardHtml();
  for (const hook of [
    'data-ai-budget-card',
    'data-budget-scope="aggregate"',
    'data-budget-scope="model"',
    'data-budget-period="day"',
    'data-budget-period="month"',
    '正在加载预算用量',
  ]) {
    assert.ok(card.includes(hook), `统计卡片缺少 ${hook}`);
  }
});

test('模型预算面板：预算/密钥双标签、策略回显、默认掩码与空态', () => {
  const panel = aiBudgetPanelHtml({
    budget: { enabled: true, dailyTokens: 100, softPercent: 70, hardAction: 'warn' },
    keyStrategy: 'first',
    upstreamKeyCount: 2,
  });
  for (const hook of [
    'id="ai-budget-panel"',
    'data-budget-panel-state>已配置',
    'data-budget-tab="budget"',
    'data-budget-tab="keys"',
    'data-key-count>2<',
    '共 2/10 个密钥',
    'value="first" checked',
    'data-key-list',
    'data-key-add',
    '列表只显示掩码',
  ]) {
    assert.ok(panel.includes(hook), `预算面板缺少 ${hook}`);
  }
  assert.match(panel, /data-budget-field="dailyTokens"[^>]*value="100"/);
  assert.ok(panel.includes('value="70"'));
  assert.ok(panel.includes('<option value="warn" selected>'));
});


test('模型预算面板：未配置时显示未配置徽标', () => {
  const panel = aiBudgetPanelHtml({});
  assert.ok(panel.includes('data-budget-panel-state>未配置'));
  assert.ok(panel.includes('data-key-count>0<'));
});
