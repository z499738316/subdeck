import { db } from '../../../db.js';
import {
  budgetIsActive,
  budgetPeriodRange,
  budgetRetentionCutoff,
  normalizeAiBudget,
} from '../../../shared/ai/budget-config.js';
import {
  counterRow,
  finiteNonNegative,
  maybeDispatchAlert,
  readAiBudgetEnforcement,
  tokenBudgetAppliesToAggregate,
  tokenBudgetAppliesToModel,
  usageFromRow,
} from './budget.js';
import { estimateRequestCost, unitUsageOf } from './estimate.js';
import { aiModelRows } from '../../../shared/ai/models.js';

function upsertCounter({
  scopeType,
  scopeId,
  periodType,
  periodKey,
  tokensIn,
  tokensOut,
  requests,
  billableRequests,
  cost,
  costUnknown,
  characters,
  audioSeconds,
  images,
  videoSeconds,
  estimatedRequests,
  nowIso,
}) {
  db.prepare(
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
  ).run(
    String(scopeType),
    Number(scopeId),
    String(periodType),
    String(periodKey),
    finiteNonNegative(tokensIn),
    finiteNonNegative(tokensOut),
    finiteNonNegative(requests),
    finiteNonNegative(billableRequests),
    finiteNonNegative(cost),
    finiteNonNegative(costUnknown),
    finiteNonNegative(characters),
    finiteNonNegative(audioSeconds),
    finiteNonNegative(images),
    finiteNonNegative(videoSeconds),
    finiteNonNegative(estimatedRequests),
    String(nowIso),
  );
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
      // token 预算适用性按命中行有效类型/有效 pricing；未命中回退资源级。
      tokenBudget: tokenBudgetAppliesToModel(resource, model, row),
    });
  }
  return scopes;
}

function recordScopePeriod({
  scope,
  periodType,
  now,
  createdAt,
  tokensIn,
  tokensOut,
  units,
  costInfo,
  estimatedRequests,
  enforcement,
}) {
  const range = budgetPeriodRange(periodType, now);
  upsertCounter({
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
    estimatedRequests,
    nowIso: createdAt,
  });
  if (!budgetIsActive(scope.budget)) return;
  const row = counterRow(scope.scopeType, scope.scopeId, periodType, range.key);
  maybeDispatchAlert({
    scopeType: scope.scopeType,
    scopeId: scope.scopeId,
    name: scope.name,
    budget: scope.budget,
    periodType,
    row,
    usage: usageFromRow(row),
    now,
    enforcement,
    tokenBudget: scope.tokenBudget,
  });
}

/**
 * 响应完成后计数聚合与模型两个作用域、日与月两个周期。
 * model 为命中条目的对外名（映射）：按映射找行，再按行有效类型/价格计费；
 * 不新增计数器维度。返回计数结果供测试/日志使用；内部异常由调用方吸收，不影响响应。
 */
export function recordAiUsage({
  aggregate,
  resource,
  usage = {},
  protocol,
  path,
  model = '',
  row: explicitRow = null,
  now = Date.now(),
} = {}) {
  const createdAt = new Date(now).toISOString();
  const requested = String(model || '').trim();
  // 命中目标行优先（同一对外名可映射到多行，价格按实际使用行计费）。
  const row =
    explicitRow ||
    (requested
      ? aiModelRows(resource?.ai).find(
          (item) => item.mappings.includes(requested) || item.model === requested,
        ) || null
      : null);
  const costInfo = estimateRequestCost({
    resource,
    usage,
    row,
    createdAt,
    protocol,
    path,
  });
  const tokensIn = finiteNonNegative(usage.inputTokens);
  const tokensOut = finiteNonNegative(usage.outputTokens);
  const units = unitUsageOf(usage);
  const scopes = usageScopes({ aggregate, resource, model: requested, row });
  const enforcement = readAiBudgetEnforcement();
  for (const scope of scopes) {
    for (const periodType of ['day', 'month']) {
      recordScopePeriod({
        scope,
        periodType,
        now,
        createdAt,
        tokensIn,
        tokensOut,
        units,
        costInfo,
        estimatedRequests: usage.estimated ? 1 : 0,
        enforcement,
      });
    }
  }
  return { ...costInfo, createdAt };
}

/** 删除 13 个月前（含）的计数行；幂等，可在查询/启动时懒调用。 */
export function pruneAiUsageCounters(now = Date.now()) {
  let removed = 0;
  for (const periodType of ['day', 'month']) {
    const cutoff = budgetRetentionCutoff(periodType, now);
    const result = db
      .prepare('DELETE FROM ai_usage_counters WHERE period_type = ? AND period_key < ?')
      .run(periodType, cutoff);
    removed += Number(result.changes) || 0;
  }
  return removed;
}
