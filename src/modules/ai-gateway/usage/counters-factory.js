/*
 * AI 用量计数工厂（B5a）：注入 DB 与预算模块；旧 HTTP 门面用旧 DB 绑定。
 */
import {
  budgetIsActive,
  budgetPeriodRange,
  budgetRetentionCutoff,
  normalizeAiBudget,
} from '../../../shared/ai/budget-config.js';
import {
  finiteNonNegative,
  tokenBudgetAppliesToAggregate,
  tokenBudgetAppliesToModel,
  usageFromRow,
} from './budget-core.js';
import { estimateRequestCost, unitUsageOf } from './estimate.js';
import { aiModelRows } from '../../../shared/ai/models.js';

function counterPayload(args) {
  return [
    String(args.scopeType),
    Number(args.scopeId),
    String(args.periodType),
    String(args.periodKey),
    finiteNonNegative(args.tokensIn),
    finiteNonNegative(args.tokensOut),
    finiteNonNegative(args.requests),
    finiteNonNegative(args.billableRequests),
    finiteNonNegative(args.cost),
    finiteNonNegative(args.costUnknown),
    finiteNonNegative(args.characters),
    finiteNonNegative(args.audioSeconds),
    finiteNonNegative(args.images),
    finiteNonNegative(args.videoSeconds),
    finiteNonNegative(args.estimatedRequests),
    String(args.nowIso),
  ];
}

function createCounterUpsert(db) {
  const statement = db.prepare(
    `INSERT INTO ai_usage_counters
       (scope_type, scope_id, period_type, period_key, tokens_in, tokens_out,
        requests, billable_requests, cost, cost_unknown, characters, audio_seconds,
        images, video_seconds, estimated_requests, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(scope_type, scope_id, period_type, period_key) DO UPDATE SET
       tokens_in = tokens_in + excluded.tokens_in,
       tokens_out = tokens_out + excluded.tokens_out,
       requests = requests + excluded.requests,
       billable_requests = billable_requests + excluded.billable_requests,
       cost = cost + excluded.cost,
       cost_unknown = cost_unknown + excluded.cost_unknown,
       characters = characters + excluded.characters,
       audio_seconds = audio_seconds + excluded.audio_seconds,
       images = images + excluded.images,
       video_seconds = video_seconds + excluded.video_seconds,
       estimated_requests = estimated_requests + excluded.estimated_requests,
       updated_at = excluded.updated_at`,
  );
  return (args) => statement.run(...counterPayload(args));
}

function usageScopes({ aggregate, resource, model, row }) {
  const scopes = [];
  if (aggregate?.id) {
    scopes.push({
      scopeType: 'aggregate',
      scopeId: aggregate.id,
      name: aggregate.name,
      budget: normalizeAiBudget(aggregate.config?.budget || {}, { strict: false }).value,
      tokenBudget: tokenBudgetAppliesToAggregate(aggregate),
    });
  }
  if (resource?.id) {
    scopes.push({
      scopeType: 'model',
      scopeId: resource.id,
      name: resource.name,
      budget: resource.ai?.budget || null,
      tokenBudget: tokenBudgetAppliesToModel(resource, model, row),
    });
  }
  return scopes;
}

function recordScopePeriod(ctx, args) {
  const { scope, periodType, current, createdAt, tokensIn, tokensOut, units, costInfo } = args;
  const range = budgetPeriodRange(periodType, current);
  ctx.upsert({
    scopeType: scope.scopeType,
    scopeId: scope.scopeId,
    periodType,
    periodKey: range.key,
    tokensIn,
    tokensOut,
    requests: 1,
    billableRequests: costInfo.billable ? 1 : 0,
    cost: finiteNonNegative(costInfo.cost),
    costUnknown: costInfo.costUnknown ? 1 : 0,
    characters: units.characters,
    audioSeconds: units.audio_seconds,
    images: units.images,
    videoSeconds: units.video_seconds,
    estimatedRequests: args.estimatedRequests,
    nowIso: createdAt,
  });
  if (!budgetIsActive(scope.budget)) return;
  const row = ctx.budget.counterRow(scope.scopeType, scope.scopeId, periodType, range.key);
  ctx.budget.maybeDispatchAlert({
    scopeType: scope.scopeType,
    scopeId: scope.scopeId,
    name: scope.name,
    budget: scope.budget,
    periodType,
    row,
    usage: usageFromRow(row),
    current,
    enforcement: args.enforcement,
    tokenBudget: scope.tokenBudget,
  });
}

function resolveUsageRow(resource, requested, explicitRow) {
  if (explicitRow) return explicitRow;
  if (!requested) return null;
  return (
    aiModelRows(resource?.ai).find(
      (item) => item.mappings.includes(requested) || item.model === requested,
    ) || null
  );
}

function createUsageRecorder(ctx) {
  return function recordAiUsage({
    aggregate,
    resource,
    usage = {},
    protocol,
    path,
    model = '',
    row: explicitRow = null,
    now: current = ctx.now(),
  } = {}) {
    const createdAt = new Date(current).toISOString();
    const requested = String(model || '').trim();
    const row = resolveUsageRow(resource, requested, explicitRow);
    const costInfo = estimateRequestCost({
      resource,
      usage,
      row,
      createdAt,
      protocol,
      path,
      holidayCalendar:
        typeof ctx.loadHolidayCalendar === 'function' ? ctx.loadHolidayCalendar() : null,
    });
    const scopes = usageScopes({ aggregate, resource, model: requested, row });
    const enforcement = ctx.budget.readAiBudgetEnforcement();
    const base = {
      current,
      createdAt,
      tokensIn: finiteNonNegative(usage.inputTokens),
      tokensOut: finiteNonNegative(usage.outputTokens),
      units: unitUsageOf(usage),
      costInfo,
      estimatedRequests: usage.estimated ? 1 : 0,
      enforcement,
    };
    for (const scope of scopes) {
      for (const periodType of ['day', 'month']) {
        recordScopePeriod(ctx, { ...base, scope, periodType });
      }
    }
    return { ...costInfo, createdAt };
  };
}

function pruneUsageCounters(ctx, current = ctx.now()) {
  let removed = 0;
  for (const periodType of ['day', 'month']) {
    const cutoff = budgetRetentionCutoff(periodType, current);
    const result = ctx.db
      .prepare('DELETE FROM ai_usage_counters WHERE period_type = ? AND period_key < ?')
      .run(periodType, cutoff);
    removed += Number(result.changes) || 0;
  }
  return removed;
}

export function createUsageCounters({
  db,
  budget,
  now = Date.now,
  loadHolidayCalendar = null,
} = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('计数模块需要数据库连接');
  if (!budget) throw new Error('计数模块需要预算模块');
  const ctx = { db, budget, now, loadHolidayCalendar, upsert: createCounterUpsert(db) };
  return {
    recordAiUsage: createUsageRecorder(ctx),
    pruneAiUsageCounters: (current) => pruneUsageCounters(ctx, current),
  };
}
