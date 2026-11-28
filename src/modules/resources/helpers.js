import { findResourceById } from '../../db.js';
import { computeStats } from '../../resources.js';
import { getBudgetUsage } from '../ai-gateway/service.js';
import { HttpError } from '../../errors.js';

/*
 * resources 域内共享 helper：只服务本域 handler。
 *
 * 跨域 helper（slug 冲突检查、budgetPayload、collectRuleFormatSourcesForAggregate）
 * 仍由 server.js 通过 handlerDeps 注入，保证 resources / aggregates / 公开端点
 * 全仓只有一份实现。
 */
/**
 * 资源响应序列化：资源不再对外发布，公开路径与访问密钥都不下发。
 * slug 仅作内部标识（版本/审计/文件名），不作为公开地址。
 */
export function serializeResource(resource, { includeContent = true } = {}) {
  const { content, ...rest } = resource;
  delete rest.accessToken;
  const out = {
    ...rest,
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
