/* B3b aggregates 预算/启停/内容缓存：只改目标字段，条件 CAS。 */
import { HttpError } from '../../../infra/errors.js';
import {
  budgetHasConfig,
  budgetPayload,
  budgetPeriodRange,
  normalizeAiBudget,
} from '../../../shared/ai/budget-config.js';
import { isAggregateExpired } from '../../../shared/aggregate-expiry.js';

function usageOf(db, aggregateId, period, now) {
  const { key } = budgetPeriodRange(period, now);
  const row = db
    .prepare(
      `SELECT * FROM ai_usage_counters
       WHERE scope_type = 'aggregate' AND scope_id = ? AND period_type = ? AND period_key = ?`,
    )
    .get(Number(aggregateId), period, key);
  const num = (value) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const tokensIn = num(row?.tokens_in);
  const tokensOut = num(row?.tokens_out);
  return {
    tokensIn,
    tokensOut,
    tokens: tokensIn + tokensOut,
    requests: num(row?.requests),
    billableRequests: num(row?.billable_requests),
    cost: num(row?.cost),
    costUnknown: num(row?.cost_unknown),
    characters: num(row?.characters),
    audioSeconds: num(row?.audio_seconds),
    images: num(row?.images),
    videoSeconds: num(row?.video_seconds),
    estimatedRequests: num(row?.estimated_requests),
    softAlertAt: row?.soft_alert_at || '',
    hardAlertAt: row?.hard_alert_at || '',
    updatedAt: row?.updated_at || '',
  };
}

function requireAi(aggregate) {
  if (aggregate.kind !== 'ai') {
    throw new HttpError(400, '该聚合不是 AI 聚合', { code: 'validation_failed' });
  }
}

function aiBudgetGet(ctx, id) {
  const aggregate = ctx.requireInternal(id);
  requireAi(aggregate);
  const now = ctx.clock();
  return {
    budget: budgetPayload(aggregate.config?.budget),
    usage: { day: usageOf(ctx.db, id, 'day', now), month: usageOf(ctx.db, id, 'month', now) },
  };
}

function validateBudget(input) {
  if (!Object.prototype.hasOwnProperty.call(input, 'budget')) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.budget', message: '缺少预算配置' }],
    });
  }
  if (input.budget === null || typeof input.budget !== 'object' || Array.isArray(input.budget)) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.budget', message: '预算配置必须是对象' }],
    });
  }
  const normalized = normalizeAiBudget(input.budget);
  if (normalized.errors.length) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: normalized.errors.slice(0, 20).map((message) => ({
        path: 'body.budget',
        message: String(message).slice(0, 200),
      })),
    });
  }
  return normalized.value;
}

/*
 * A14 只改 config.budget：读当前 revision 后做字段级条件 UPDATE（JSON 原子更新），
 * 不再整份 config 读-改-写，也不在 CAS 失败后用旧快照重试覆盖其他配置。
 */
function writeBudget(ctx, id, budgetValue) {
  const now = new Date(ctx.clock()).toISOString();
  const hasBudget = budgetHasConfig(budgetValue);
  let current = ctx.repository.findRowById(id);
  if (!current) return false;
  let result = ctx.repository.updateBudgetCas(id, current.revision, budgetValue, hasBudget, now);
  if (Number(result.changes || 0) !== 1) {
    // 并发冲突时只重读 revision 再用字段级 CAS 重试；不携带旧 config 快照。
    current = ctx.repository.findRowById(id);
    if (!current) return false;
    result = ctx.repository.updateBudgetCas(id, current.revision, budgetValue, hasBudget, now);
  }
  return Number(result.changes || 0) === 1;
}

function aiBudgetUpdate(ctx, id, input = {}) {
  const aggregate = ctx.requireInternal(id);
  requireAi(aggregate);
  const value = validateBudget(input);
  if (!writeBudget(ctx, id, value)) {
    return {
      conflict: true,
      currentRevision: Number(ctx.repository.findRowById(id)?.revision || 0),
    };
  }
  const updated = ctx.views.rowToAggregate(ctx.repository.findRowById(id));
  const now = ctx.clock();
  return {
    budget: budgetPayload(updated.config?.budget),
    usage: { day: usageOf(ctx.db, id, 'day', now), month: usageOf(ctx.db, id, 'month', now) },
    audit: { budget: budgetPayload(updated.config?.budget) },
    revision: updated.revision,
  };
}

function setEnabled(ctx, id, enabled, expectedRevision) {
  const aggregate = ctx.requireInternal(id);
  if (enabled && isAggregateExpired(aggregate.expiresAt)) {
    throw new HttpError(409, '有效期已过，请先续期', { code: 'aggregate_expired' });
  }
  const result = ctx.repository.setEnabledCas(
    id,
    expectedRevision,
    enabled,
    new Date(ctx.clock()).toISOString(),
  );
  if (Number(result.changes || 0) !== 1) {
    return {
      conflict: true,
      currentRevision: Number(ctx.repository.findRowById(id)?.revision || 0),
    };
  }
  // 启停变化后旧公开快照失效。
  ctx.repository.clearSubscriptionContentCache(id);
  const updated = ctx.views.rowToAggregate(ctx.repository.findRowById(id));
  return {
    aggregate: ctx.views.serializeView(updated, { detail: true }),
    revision: updated.revision,
    audit: { enabled },
  };
}

function clearContentCache(ctx, id) {
  const aggregate = ctx.requireInternal(id);
  if (aggregate.kind !== 'substore') {
    throw new HttpError(409, '只有订阅聚合支持内容快照', { code: 'conflict' });
  }
  const cleared = ctx.repository.clearSubscriptionContentCache(id);
  return { cleared, audit: { cleared } };
}

export function createAggregateMutationService({ db, repository, views, clock, requireInternal }) {
  const ctx = { db, repository, views, clock, requireInternal };
  return {
    aiBudgetGet: (...args) => aiBudgetGet(ctx, ...args),
    aiBudgetUpdate: (...args) => aiBudgetUpdate(ctx, ...args),
    setEnabled: (...args) => setEnabled(ctx, ...args),
    clearContentCache: (...args) => clearContentCache(ctx, ...args),
  };
}
