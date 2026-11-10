import { createResourceAiHandlers } from './ai.js';
import { createResourceCrudHandlers } from './crud.js';
import { createRuleFormatPreviewHandlers } from './rule-format-preview.js';
import { createResourceTvboxTemplateHandlers } from './tvbox-templates.js';
import { createResourceVersionHandlers } from './versions.js';

/*
 * resources 管理端 handler 工厂（23 条路由）。
 *
 * 只依赖 server.js 注入的响应/审计基础能力与跨域共享 helper：
 * - assertResourceSlugAvailable：资源/聚合公开链接互斥检查；
 * - collectRuleFormatSourcesForAggregate：与公开规则聚合端点共用；
 * - budgetPayload：资源与聚合预算响应共用。
 * 业务逻辑全部留在 src/*.js，模块不 import server.js。
 */
export function createResourcesHandlers(deps) {
  return {
    ...createResourceCrudHandlers(deps),
    ...createResourceVersionHandlers(deps),
    ...createResourceAiHandlers(deps),
    ...createResourceTvboxTemplateHandlers(deps),
    ...createRuleFormatPreviewHandlers(deps),
  };
}
