/*
 * 应用装配实现（S6-6b-3 自 src/app.js 整迁）：createHandlerDeps → 单一 AI 网关 →
 * handler 工厂 → 路由表 → 请求入口。装配/启动顺序、handlerDeps 键、工厂调用次数与
 * 路由快照与 base 逐字一致；入口门面 src/app.js 只做 re-export。
 */
import { HttpError } from '../errors.js';
import { safeEqual } from '../infra/crypto.js';
import { findResourceById, findResourceBySlug } from '../db.js';
import { findAggregateBySlug, findAggregateBySlugAndKind } from '../aggregates.js';
import { BEHAVIORS } from '../resources.js';
import { RULE_TYPE_PROXY, normalizeRuleType } from '../legado-rules.js';
import { setAccessContext, setAccessLifecycle, trackAccess } from '../logs.js';
import { handleMcpEndpoint } from '../mcp-gateway.js';
import { AI_BODY_LIMIT, ASR_BODY_READ_TIMEOUT_MS } from '../infra/config.js';
import { sendError, sendJson, sendText } from '../http/response.js';
import { readJson, readRawBody } from '../http/body.js';
import { publicBaseFor, mcpPublicInfo } from '../http/public-base.js';
import { decodeName } from '../http/route-params.js';
import { budgetPayload } from '../shared/ai/budget-config.js';
import { createResourceAggregateLinks } from '../shared/resource-aggregate-links.js';
import { createApiRoutes } from '../http/routes/index.js';
import { createApiHandler } from '../http/router.js';
import { createRequestHandler } from '../http/server.js';
import { audit } from '../modules/logs/audit.js';
import { createAuthHandlers } from '../modules/auth/handlers.js';
import { getAuth } from '../modules/auth/session.js';
import { createLogsHandlers } from '../modules/logs/handlers.js';
import { createNotificationsHandlers } from '../modules/notifications/handlers.js';
import { createSubscriptionChecksHandlers } from '../modules/subscription-checks/handlers.js';
import { createBookSourceChecksHandlers } from '../modules/book-source-checks/handlers.js';
import { createTvboxChecksHandlers } from '../modules/tvbox-checks/handlers.js';
import { createHostsHandlers } from '../modules/monitor-hosts/handlers.js';
import { findHostRowById } from '../modules/monitor-hosts/index.js';
import { createMonitorHandlers } from '../modules/monitor-services/handlers.js';
import { getMonitorRow } from '../modules/monitor-services/index.js';
import * as monitorServiceStore from '../modules/monitor-services/store.js';
import { createMetricsHandlers } from '../modules/vm-metrics/handlers.js';
import { createMonitorStatusPageHandler } from '../modules/monitor-services/public-status-page-legacy.js';
import { createSettingsHandlers } from '../modules/settings/handlers.js';
import { createMcpHandlers } from '../modules/mcp/handlers.js';
import { createResourcesHandlers } from '../modules/resources/handlers.js';
import { createAggregatesHandlers } from '../modules/aggregates/handlers.js';
import { createSubscriptionsHandlers } from '../modules/subscriptions/handlers.js';
import { createSubscriptionsPublicRoutes } from '../modules/subscriptions/public-routes.js';
import { createAiAdminHandlers } from '../modules/ai-admin/handlers.js';
import { createAiGatewayHandler } from '../modules/ai-gateway/service.js';
import { createLogger, moduleLogger, redactUrls } from '../infra/logger.js';

const LOG_MODULE = 'app';

/* logError 依赖适配器：首参作 message，其余参数去 URL、截断后放进 context.details；默认 module=app。 */
export function createLogErrorAdapter(logger = createLogger()) {
  const log = moduleLogger(LOG_MODULE, logger);
  return (message, ...details) =>
    log.error(redactUrls(message), { details: details.map((detail) => redactUrls(detail)) });
}

/* handler 模块依赖袋：模块只依赖这里注入的既有能力，禁止反向 import 装配根。 */
function createHandlerDeps() {
  /*
   * slug 校验与规则来源收集由 shared 工厂注入真实依赖，保持全仓单一实现。
   * 统一命名空间后 kind/ruleType 仍按既有调用契约传入，但不再影响冲突判定。
   */
  const resourceAggregateLinks = createResourceAggregateLinks({
    HttpError,
    findResourceById,
    findResourceBySlug,
    findAggregateBySlug,
    normalizeRuleType,
    ruleTypeProxy: RULE_TYPE_PROXY,
    behaviors: BEHAVIORS,
  });
  const {
    assertResourceSlugAvailable,
    assertAggregateSlugAvailable,
    collectRuleFormatSourcesForAggregate,
  } = resourceAggregateLinks;

  const handlerDeps = {
    sendJson,
    sendText,
    sendError,
    readJson,
    audit,
    publicBaseFor,
    mcpPublicInfo,
    decodeName,
    trackAccess,
    setAccessContext,
    assertResourceSlugAvailable,
    assertAggregateSlugAvailable,
    budgetPayload,
    collectRuleFormatSourcesForAggregate,
    logError: createLogErrorAdapter(),
  };
  return handlerDeps;
}

/* 所有 handler 工厂只构造一次；MCP 保持与迁移前同名，路由表 handler 标识符不变。 */
function createDomainHandlers(handlerDeps) {
  const logsHandlers = createLogsHandlers(handlerDeps);
  const notificationHandlers = createNotificationsHandlers(handlerDeps);
  const subscriptionCheckHandlers = createSubscriptionChecksHandlers(handlerDeps);
  const bookSourceCheckHandlers = createBookSourceChecksHandlers(handlerDeps);
  const tvboxCheckHandlers = createTvboxChecksHandlers(handlerDeps);
  const hostsHandlers = createHostsHandlers(handlerDeps);
  const monitorHandlers = createMonitorHandlers(handlerDeps);
  const metricsHandlers = createMetricsHandlers({
    sendJson,
    findHost: findHostRowById,
    findMonitor: getMonitorRow,
  });
  const settingsHandlers = createSettingsHandlers(handlerDeps);
  const resourcesHandlers = createResourcesHandlers(handlerDeps);
  const aggregatesHandlers = createAggregatesHandlers(handlerDeps);
  const subscriptionsHandlers = createSubscriptionsHandlers(handlerDeps);
  const subscriptionsPublicRoutes = createSubscriptionsPublicRoutes(handlerDeps);
  const mcpHandlers = createMcpHandlers(handlerDeps);
  const authHandlers = createAuthHandlers({ sendJson, readJson, audit });
  const aiAdminHandlers = createAiAdminHandlers({ sendJson, readJson, audit });
  return {
    logsHandlers,
    notificationHandlers,
    subscriptionCheckHandlers,
    bookSourceCheckHandlers,
    tvboxCheckHandlers,
    hostsHandlers,
    monitorHandlers,
    metricsHandlers,
    settingsHandlers,
    resourcesHandlers,
    aggregatesHandlers,
    subscriptionsHandlers,
    subscriptionsPublicRoutes,
    mcpHandlers,
    authHandlers,
    aiAdminHandlers,
  };
}

/* 路由工厂按需从同一个 bag 解构；域命名空间与裸 handler 名互不覆盖。 */
function buildRouteBag({ mcpHandlers, authHandlers, aiAdminHandlers, ...namespaces }) {
  return {
    ...authHandlers,
    ...namespaces,
    ...mcpHandlers,
    ...aiAdminHandlers,
  };
}

/*
 * 装配根：createHandlerDeps → 单一 AI 网关 → handler 工厂 → 路由表 → 请求入口。
 * 返回 { handleRequest, apiRoutes }，供 server.js 与契约测试使用。
 */
export function createApp() {
  /*
   * `/cc` 公开网关：路由/鉴权/错误映射/访问日志编排已迁至
   * src/modules/ai-gateway/public/，这里只注入请求体、访问日志与聚合查询能力。
   */
  const handlerDeps = createHandlerDeps();
  const { handleAiGateway } = createAiGatewayHandler({
    readJson,
    readRawBody,
    aiBodyLimit: AI_BODY_LIMIT,
    asrBodyReadTimeoutMs: ASR_BODY_READ_TIMEOUT_MS,
    trackAccess,
    setAccessContext,
    setAccessLifecycle,
    findAggregateBySlugAndKind,
    safeEqual,
  });

  const domainHandlers = createDomainHandlers(handlerDeps);
  const apiRoutes = createApiRoutes(buildRouteBag(domainHandlers));
  const handleApi = createApiHandler({ apiRoutes, getAuth, sendError });
  const monitorStatusPage = createMonitorStatusPageHandler({
    store: monitorServiceStore,
  });
  const handleRequest = createRequestHandler({
    handleApi,
    handleAiGateway,
    handleMcpEndpoint,
    monitorStatusPage,
    hostInstallLink: domainHandlers.hostsHandlers.handleHostInstallLink,
    subscriptionsPublicRoutes: domainHandlers.subscriptionsPublicRoutes,
  });

  return { handleRequest, apiRoutes };
}
