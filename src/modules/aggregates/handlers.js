import { createAggregateAiBudgetHandlers } from './ai-budget.js';
import { createAggregateCrudHandlers } from './crud.js';
import { createAggregateProfileHandlers } from './profile.js';

/*
 * aggregates 管理端 handler 工厂（14 条路由）。
 *
 * 只依赖 server.js 注入的响应/审计基础能力与跨域共享 helper：
 * - assertAggregateSlugAvailable：资源/聚合公开链接互斥检查；
 * - budgetPayload：聚合与资源预算响应共用；
 * - publicBaseFor：profile 预览/下载与聚合预览的公开地址来源。
 * 业务逻辑全部留在 src/*.js，模块不 import server.js。
 */
export function createAggregatesHandlers(deps) {
  return {
    ...createAggregateCrudHandlers(deps),
    ...createAggregateProfileHandlers(deps),
    ...createAggregateAiBudgetHandlers(deps),
  };
}
