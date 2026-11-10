import { createSubscriptionCrudHandlers } from './crud.js';
import { createSubscriptionLinkHandlers } from './link.js';

/*
 * subscriptions 管理端 handler 工厂（9 条路由）。
 *
 * 订阅读写、Sub-Store 引擎调用与审计全部复用根级 src/substore.js /
 * src/subscription-checks.js / src/audit-detail.js；模块只依赖 server.js
 * 注入的响应/审计基础能力与共享 decodeName，不 import server.js。
 */
export function createSubscriptionsHandlers(deps) {
  return {
    ...createSubscriptionCrudHandlers(deps),
    ...createSubscriptionLinkHandlers(deps),
  };
}
