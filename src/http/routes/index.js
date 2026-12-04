import { createAuthRoutes } from './auth.js';
import { createResourceCoreRoutes } from './resources-core.js';
import { createMcpAggregationRoutes, createMcpServerRoutes, createMcpToolRoutes } from './mcp.js';
import { createHostRoutes } from './hosts.js';
import { createHostPublicRoutes } from './hosts-public.js';
import { createHostAccessRoutes } from './host-access.js';
import { createMetricsRoutes } from './metrics.js';
import { createMonitorRoutes } from './monitors.js';
import { createResourceDetailRoutes, createResourceVersionRoutes } from './resource-versions.js';
import { createPreviewRoutes } from './previews.js';
import { createAggregateRoutes, createAggregateContentCacheRoutes } from './aggregates.js';
import { createSubscriptionRoutes } from './subscriptions.js';
import { createSubscriptionCheckRoutes } from './subscription-checks.js';
import { createBookSourceCheckRoutes } from './book-source-checks.js';
import { createTvboxCheckRoutes } from './tvbox-checks.js';
import { createResourceTvboxTemplateRoutes } from './resource-tvbox-templates.js';
import { createNotificationRoutes } from './notifications.js';
import { createSettingsRoutes } from './settings.js';
import { createAiAdminRoutes } from './ai-admin.js';
import { createLogRoutes } from './logs.js';

/*
 * 绝对路由表：拼接顺序即匹配优先级（先命中先返回），
 * 任何重排都会改变公开契约；新增路由只能追加到对应域或表尾。
 */
export function createApiRoutes(handlers) {
  return [
    ...createAuthRoutes(handlers),
    ...createResourceCoreRoutes(handlers),
    ...createMcpServerRoutes(handlers),
    ...createMcpAggregationRoutes(handlers),
    ...createMcpToolRoutes(handlers),
    ...createHostRoutes(handlers),
    ...createHostPublicRoutes(handlers),
    ...createMonitorRoutes(handlers),
    ...createResourceVersionRoutes(handlers),
    ...createResourceDetailRoutes(handlers),
    ...createPreviewRoutes(handlers),
    ...createAggregateRoutes(handlers),
    ...createSubscriptionRoutes(handlers),
    ...createSubscriptionCheckRoutes(handlers),
    ...createBookSourceCheckRoutes(handlers),
    ...createTvboxCheckRoutes(handlers),
    ...createResourceTvboxTemplateRoutes(handlers),
    ...createNotificationRoutes(handlers),
    ...createSettingsRoutes(handlers),
    ...createAiAdminRoutes(handlers),
    ...createLogRoutes(handlers),
    // 2.7.0 内容快照清除：追加在表尾，保持既有路由绝对索引不变。
    ...createAggregateContentCacheRoutes(handlers),
    // 2.8.1 主机接入新方式（短链接/脚本/离线包）管理端路由：继续追加在表尾。
    ...createHostAccessRoutes(handlers),
    // 2.10.0 长期指标查询：继续追加在表尾，既有路由绝对索引不变。
    ...createMetricsRoutes(handlers),
  ];
}
