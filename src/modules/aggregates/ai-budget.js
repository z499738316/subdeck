import { findAggregateById, updateAggregate } from '../../aggregates.js';
import { budgetHasConfig, normalizeAiBudget } from '../../shared/ai/budget-config.js';
import { getBudgetUsage } from '../ai-gateway/service.js';
import { HttpError } from '../../errors.js';

/*
 * D8 聚合级 AI 预算读写：只改 config.budget，不动模型列表与其他配置。
 *
 * budgetPayload 由 server.js 注入，与资源预算响应共用同一份掩码/规范化逻辑。
 */
export function createAggregateAiBudgetHandlers({ sendJson, readJson, audit, budgetPayload }) {
  function handleGetAggregateAiBudget(req, res, { params }) {
    const aggregate = requireAiAggregate(params[0]);
    sendJson(res, 200, {
      budget: budgetPayload(aggregate.config?.budget),
      usage: aggregateBudgetUsagePreview(aggregate),
    });
  }

  async function handleUpdateAggregateAiBudget(req, res, { params }) {
    const aggregate = requireAiAggregate(params[0]);
    const body = await readJson(req);
    if (!Object.prototype.hasOwnProperty.call(body, 'budget')) {
      throw new HttpError(400, '缺少预算配置');
    }
    const normalized = normalizeAiBudget(body.budget || {});
    if (normalized.errors.length) {
      throw new HttpError(400, normalized.errors[0], {
        errors: normalized.errors,
        errorDetails: normalized.errorDetails,
        code: 'invalid_ai_budget',
      });
    }
    const config = { ...(aggregate.config || {}) };
    if (budgetHasConfig(normalized.value)) config.budget = normalized.value;
    else delete config.budget;
    const updated = updateAggregate(aggregate.id, { ...aggregate, config });
    audit(req, 'aggregate.ai_budget_update', {
      targetType: 'aggregate',
      targetId: aggregate.id,
      targetName: aggregate.name,
      detail: { budget: budgetPayload(updated.config?.budget) },
    });
    sendJson(res, 200, {
      budget: budgetPayload(updated.config?.budget),
      usage: aggregateBudgetUsagePreview(updated),
    });
  }

  return { handleGetAggregateAiBudget, handleUpdateAggregateAiBudget };
}

function requireAiAggregate(id) {
  const aggregate = findAggregateById(id);
  if (!aggregate) throw new HttpError(404, '聚合配置不存在');
  if (aggregate.kind !== 'ai') throw new HttpError(400, '该聚合不是 AI 聚合');
  return aggregate;
}

function aggregateBudgetUsagePreview(aggregate, now = Date.now()) {
  return {
    day: getBudgetUsage('aggregate', aggregate.id, 'day', now),
    month: getBudgetUsage('aggregate', aggregate.id, 'month', now),
  };
}
