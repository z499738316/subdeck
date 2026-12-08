/* AI 用量报表（参数化 3.0 db；GET 只读，不做 13 个月懒清理）。 */
import {
  budgetHasConfig,
  budgetIsActive,
  budgetPeriodRange,
  evaluateBudgetUsage,
  normalizeAiBudget,
} from '../../../shared/ai/budget-config.js';
import { computeBudgetPrediction } from '../../../shared/ai/budget-forecast.js';
import {
  aiBillingScopeForRow,
  aiEffectivePricingForRow,
  aiModelRows,
} from '../../../shared/ai/models.js';
import { aiDefaultBillingUnit } from '../../../shared/ai/protocol/index.js';
import { paginationOf, readPagination } from '../../b3b/service.js';
import { aiView } from '../../b3b/service.js';
import { readAiBudgetEnforcement } from '../settings.js';
import { listResourceRowsByKind } from '../repository.js';

function finiteNonNegative(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function usageFromRow(row) {
  const tokensIn = finiteNonNegative(row?.tokens_in);
  const tokensOut = finiteNonNegative(row?.tokens_out);
  return {
    tokensIn,
    tokensOut,
    tokens: tokensIn + tokensOut,
    requests: finiteNonNegative(row?.requests),
    billableRequests: finiteNonNegative(row?.billable_requests),
    cost: finiteNonNegative(row?.cost),
    costUnknown: finiteNonNegative(row?.cost_unknown),
    characters: finiteNonNegative(row?.characters),
    audioSeconds: finiteNonNegative(row?.audio_seconds),
    images: finiteNonNegative(row?.images),
    videoSeconds: finiteNonNegative(row?.video_seconds),
    estimatedRequests: finiteNonNegative(row?.estimated_requests),
    softAlertAt: row?.soft_alert_at || '',
    hardAlertAt: row?.hard_alert_at || '',
    updatedAt: row?.updated_at || '',
  };
}

function counterRow(db, scopeType, scopeId, periodType, periodKey) {
  return db
    .prepare(
      `SELECT * FROM ai_usage_counters
       WHERE scope_type = ? AND scope_id = ? AND period_type = ? AND period_key = ?`,
    )
    .get(String(scopeType), Number(scopeId), String(periodType), String(periodKey));
}

/** 与旧 tokenBudgetAppliesToModel 同语义；resource 为 aiView 投影。 */
function tokenBudgetAppliesToModel(resource, model = '', row = null) {
  const ai = resource?.ai || {};
  const name = String(model ?? '').trim();
  const target =
    row ||
    (name
      ? aiModelRows(ai).find((item) => item.mappings.includes(name) || item.model === name)
      : null) ||
    null;
  const modelType = target ? target.effectiveType : ai.modelType || 'chat';
  if (modelType === 'chat') return true;
  const pricing = target ? aiEffectivePricingForRow(ai, target) : null;
  if (pricing?.configured) {
    if (pricing.mode === 'per_request' || pricing.mode === 'expression') return false;
    if (pricing.mode === 'per_unit') {
      return aiBillingScopeForRow(ai, target).unit === 'tokens';
    }
  }
  return aiDefaultBillingUnit(modelType) === 'tokens';
}

function configuredAggregates(db) {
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
        tokenBudget: true,
      });
    }
  }
  return list;
}

function configuredModels(db) {
  return listResourceRowsByKind(db, 'ai_model')
    .map((row) => ({ row, view: aiView(row, { hasKey: false }) }))
    .filter(({ view }) => budgetHasConfig(view?.budget))
    .map(({ row, view }) => ({
      scopeType: 'model',
      scopeId: Number(row.id),
      name: row.name,
      budget: view.budget,
      tokenBudget: tokenBudgetAppliesToModel({ ai: view }, '', null),
    }));
}

function reportLimits(item, periodType) {
  if (periodType === 'month') {
    return {
      tokens: item.tokenBudget ? item.budget.monthlyTokens : null,
      cost: item.budget.monthlyCost,
    };
  }
  return { tokens: item.tokenBudget ? item.budget.dailyTokens : null, cost: item.budget.dailyCost };
}

function reportItem(db, item, periodType, now, enforcement) {
  const range = budgetPeriodRange(periodType, now);
  const usage = usageFromRow(counterRow(db, item.scopeType, item.scopeId, periodType, range.key));
  const evaluated = evaluateBudgetUsage(
    item.budget,
    { ...usage, periodType },
    { enforcement, tokenBudget: item.tokenBudget },
  );
  const lastAlertAt = [usage.softAlertAt, usage.hardAlertAt].filter(Boolean).sort().pop() || '';
  const prediction = computeBudgetPrediction({
    budget: item.budget,
    usage: { tokens: usage.tokens, cost: usage.cost },
    periodType,
    tokenBudget: item.tokenBudget,
    range,
    now,
  });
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
    prediction,
  };
}

/** 全量报表（导出用）：不分页，保持与分页响应同一排序与口径。 */
function buildReport(db, query, now) {
  const scopeType = query.scope === 'model' ? 'model' : 'aggregate';
  const periodType = query.period === 'month' ? 'month' : 'day';
  const enforcement = readAiBudgetEnforcement(db);
  const list = scopeType === 'model' ? configuredModels(db) : configuredAggregates(db);
  const items = list.map((item) => reportItem(db, item, periodType, now, enforcement));
  items.sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1) || a.name.localeCompare(b.name));
  const range = budgetPeriodRange(periodType, now);
  return {
    items,
    meta: {
      scope: scopeType,
      period: periodType,
      periodKey: range.key,
      resetAt: new Date(range.resetAtMs).toISOString(),
      enforcement,
    },
  };
}

export function createAiUsageService({ db, clock = Date.now } = {}) {
  if (!db) throw new Error('AI 用量服务需要 db');
  function usageReport(query = {}) {
    const now = clock();
    const report = buildReport(db, query, now);
    const { page, pageSize, offset } = readPagination(query);
    return {
      items: report.items.slice(offset, offset + pageSize),
      pagination: paginationOf({ page, pageSize, total: report.items.length }),
      meta: report.meta,
    };
  }
  usageReport.all = function usageReportAll(query = {}) {
    return buildReport(db, query, clock()).items;
  };
  return usageReport;
}
