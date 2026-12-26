/*
 * AI 用量报表范围枚举单一来源（Phase 1 批次 4，T20-01）。
 * 放在 shared/ai：契约 schema（http/fastify/contracts/b3c-ai-schemas.ts）、
 * 路由导出白名单（http/fastify/routes/b3c-ai-routes.ts）与模块聚合
 * （modules/b3c/ai/usage.ts）三方同引本常量，避免 http→modules 反向依赖成环。
 * 纯常量，不 import db/http/环境。
 */

/** 报表/导出可用的范围取值；workbench 为批次 4 新增（01 §4.3）。 */
export const AI_USAGE_SCOPES = ['aggregate', 'model', 'key', 'workbench'] as const;

export type AiUsageScope = (typeof AI_USAGE_SCOPES)[number];

export function isAiUsageScope(value: unknown): value is AiUsageScope {
  return (AI_USAGE_SCOPES as readonly string[]).includes(String(value));
}
