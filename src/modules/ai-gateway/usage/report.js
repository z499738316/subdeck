import { db, listResourcesByKind } from '../../../db.js';
import {
  budgetHasConfig,
  budgetIsActive,
  budgetPeriodRange,
  evaluateBudgetUsage,
  normalizeAiBudget,
} from '../../../shared/ai/budget-config.js';
import {
  counterRow,
  readAiBudgetEnforcement,
  tokenBudgetAppliesToAggregate,
  tokenBudgetAppliesToModel,
  usageFromRow,
} from './budget.js';

function configuredAggregateBudgets() {
  const rows = db
    .prepare("SELECT id, name, config FROM aggregates WHERE kind = 'ai' ORDER BY id ASC")
    .all();
  const list = [];
  for (const row of rows) {
    let config;
    try {
      config = JSON.parse(row.config || '{}') || {};
    } catch {
      config = {};
    }
    const budget = normalizeAiBudget(config.budget || {}, { strict: false }).value;
    if (budgetHasConfig(budget)) {
      list.push({
        scopeType: 'aggregate',
        scopeId: Number(row.id),
        name: row.name,
        budget,
        tokenBudget: tokenBudgetAppliesToAggregate({ config }),
      });
    }
  }
  return list;
}

function configuredModelBudgets() {
  return listResourcesByKind('ai_model')
    .filter((resource) => budgetHasConfig(resource.ai?.budget))
    .map((resource) => ({
      scopeType: 'model',
      scopeId: resource.id,
      name: resource.name,
      budget: resource.ai.budget,
      tokenBudget: tokenBudgetAppliesToModel(resource),
    }));
}

function reportLimits(item, periodType) {
  if (periodType === 'month') {
    return {
      tokens: item.tokenBudget ? item.budget.monthlyTokens : null,
      cost: item.budget.monthlyCost,
    };
  }
  return {
    tokens: item.tokenBudget ? item.budget.dailyTokens : null,
    cost: item.budget.dailyCost,
  };
}

function reportItem({ item, periodType, now, enforcement }) {
  const range = budgetPeriodRange(periodType, now);
  const row = counterRow(item.scopeType, item.scopeId, periodType, range.key);
  const usage = usageFromRow(row);
  const evaluated = evaluateBudgetUsage(
    item.budget,
    { ...usage, periodType },
    { enforcement, tokenBudget: item.tokenBudget },
  );
  const lastAlertAt = [usage.softAlertAt, usage.hardAlertAt].filter(Boolean).sort().pop() || '';
  return {
    scope: item.scopeType,
    scopeId: item.scopeId,
    name: item.name,
    period: periodType,
    periodKey: range.key,
    resetAt: new Date(range.resetAtMs).toISOString(),
    enabled: Boolean(item.budget.enabled),
    active: budgetIsActive(item.budget),
    hardAction: item.budget.hardAction,
    softPercent: item.budget.softPercent,
    limits: reportLimits(item, periodType),
    tokenBudgetApplicable: Boolean(item.tokenBudget),
    tokensIn: usage.tokensIn,
    tokensOut: usage.tokensOut,
    tokens: usage.tokens,
    requests: usage.requests,
    billableRequests: usage.billableRequests,
    characters: usage.characters,
    audioSeconds: usage.audioSeconds,
    images: usage.images,
    videoSeconds: usage.videoSeconds,
    estimatedRequests: usage.estimatedRequests,
    cost: usage.cost,
    costUnknown: usage.costUnknown,
    percent: evaluated.percent,
    status: evaluated.status,
    lastAlertAt,
  };
}

/**
 * 统计页用量接口数据。只列出已配置预算的作用域；未配置时 items 为空，
 * 前端显示「未配置预算」空态，不伪造 0 上限。
 */
export function getAiUsageReport({ scope = 'aggregate', period = 'day', now = Date.now() } = {}) {
  const periodType = period === 'month' ? 'month' : 'day';
  const scopeType = scope === 'model' ? 'model' : 'aggregate';
  const enforcement = readAiBudgetEnforcement();
  const list = scopeType === 'model' ? configuredModelBudgets() : configuredAggregateBudgets();
  const items = list.map((item) => reportItem({ item, periodType, now, enforcement }));
  items.sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1) || a.name.localeCompare(b.name));
  const range = budgetPeriodRange(periodType, now);
  return {
    scope: scopeType,
    period: periodType,
    periodKey: range.key,
    resetAt: new Date(range.resetAtMs).toISOString(),
    enforcement,
    items,
  };
}
