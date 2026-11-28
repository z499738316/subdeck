import { authRoute } from './route.js';

// 资源版本、同步、AI 预算/上游密钥与资源明细路由。
// 顺序是外部契约的一部分：只能追加，不能重排。
// 额外密钥排序的 `order` 不是数字，不会被 :keyId 路由吞掉，仍放在同域末尾。
export function createResourceVersionRoutes({ resourcesHandlers }) {
  return [
    authRoute(
      'GET',
      /^\/api\/resources\/([^/]+)\/versions\/diff$/,
      resourcesHandlers.handleDiffResourceVersions,
    ),
    authRoute(
      'GET',
      /^\/api\/resources\/([^/]+)\/versions$/,
      resourcesHandlers.handleListResourceVersions,
    ),
    authRoute(
      'POST',
      /^\/api\/resources\/([^/]+)\/versions\/([^/]+)\/restore$/,
      resourcesHandlers.handleRestoreResourceVersion,
    ),
    authRoute('POST', /^\/api\/resources\/(\d+)\/sync$/, resourcesHandlers.handleSyncResource),
    authRoute(
      'GET',
      /^\/api\/resources\/(\d+)\/ai-key$/,
      resourcesHandlers.handleRevealResourceAiKey,
    ),
    authRoute(
      'GET',
      /^\/api\/resources\/(\d+)\/ai-budget$/,
      resourcesHandlers.handleGetResourceAiBudget,
    ),
    authRoute(
      'PUT',
      /^\/api\/resources\/(\d+)\/ai-budget$/,
      resourcesHandlers.handleUpdateResourceAiBudget,
    ),
    authRoute(
      'GET',
      /^\/api\/resources\/(\d+)\/ai-upstream-keys$/,
      resourcesHandlers.handleListResourceUpstreamKeys,
    ),
    authRoute(
      'POST',
      /^\/api\/resources\/(\d+)\/ai-upstream-keys$/,
      resourcesHandlers.handleCreateResourceUpstreamKey,
    ),
    authRoute(
      'PUT',
      /^\/api\/resources\/(\d+)\/ai-upstream-keys\/(\d+)$/,
      resourcesHandlers.handleUpdateResourceUpstreamKey,
    ),
    authRoute(
      'DELETE',
      /^\/api\/resources\/(\d+)\/ai-upstream-keys\/(\d+)$/,
      resourcesHandlers.handleDeleteResourceUpstreamKey,
    ),
    authRoute(
      'PUT',
      /^\/api\/resources\/(\d+)\/ai-upstream-keys\/order$/,
      resourcesHandlers.handleReorderResourceUpstreamKeys,
    ),
  ];
}

export function createResourceDetailRoutes(handlers) {
  const { resourcesHandlers } = handlers;
  return [
    authRoute('GET', /^\/api\/resources\/(\d+)$/, resourcesHandlers.handleGetResource),
    authRoute('PUT', /^\/api\/resources\/(\d+)$/, resourcesHandlers.handleUpdateResource),
    authRoute('DELETE', /^\/api\/resources\/(\d+)$/, resourcesHandlers.handleDeleteResource),
    authRoute(
      'POST',
      /^\/api\/resources\/(\d+)\/duplicate$/,
      resourcesHandlers.handleDuplicateResource,
    ),
    authRoute(
      'GET',
      /^\/api\/resources\/(\d+)\/availability$/,
      resourcesHandlers.handleResourceAvailability,
    ),
  ];
}
