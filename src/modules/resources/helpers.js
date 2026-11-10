import { findResourceById } from '../../db.js';
import { computeStats, resourcePublicPath } from '../../resources.js';
import { getBudgetUsage } from '../ai-gateway/service.js';
import { HttpError } from '../../errors.js';

/*
 * resources 域内共享 helper：只服务本域 handler。
 *
 * 跨域 helper（slug 冲突检查、budgetPayload、collectRuleFormatSourcesForAggregate）
 * 仍由 server.js 通过 handlerDeps 注入，保证 resources / aggregates / 公开端点
 * 全仓只有一份实现。
 */
export function serializeResource(resource, { includeContent = true } = {}) {
  const { content, ...rest } = resource;
  const out = {
    ...rest,
    publicPath: resourcePublicPath(resource),
    stats: computeStats(resource),
  };
  if (includeContent) out.content = content;
  return out;
}

export function requireAiModelResource(id) {
  const resource = findResourceById(id);
  if (!resource) throw new HttpError(404, 'AI 模型不存在');
  if (resource.kind !== 'ai_model') throw new HttpError(400, '该资源不是 AI 模型');
  return resource;
}

export function budgetUsagePreview(resource, now = Date.now()) {
  return {
    day: getBudgetUsage('model', resource.id, 'day', now),
    month: getBudgetUsage('model', resource.id, 'month', now),
  };
}
