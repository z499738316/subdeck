import { authRoute } from './route.js';

// 聚合管理路由（含 profile 版本与 AI 预算）。
// 顺序是外部契约的一部分：只能追加，不能重排。
export function createAggregateRoutes(handlers) {
  const { aggregatesHandlers } = handlers;
  return [
    authRoute('GET', '/api/aggregates', aggregatesHandlers.handleListAggregates),
    authRoute('POST', '/api/aggregates', aggregatesHandlers.handleCreateAggregate),
    authRoute('POST', '/api/aggregates/preview', aggregatesHandlers.handlePreviewAggregate),
    authRoute('GET', /^\/api\/aggregates\/(\d+)$/, aggregatesHandlers.handleGetAggregate),
    authRoute(
      'GET',
      /^\/api\/aggregates\/(\d+)\/profile\/preview$/,
      aggregatesHandlers.handleProfilePreview,
    ),
    authRoute(
      'GET',
      /^\/api\/aggregates\/(\d+)\/profile\/download$/,
      aggregatesHandlers.handleProfileDownload,
    ),
    authRoute(
      'GET',
      /^\/api\/aggregates\/(\d+)\/profile\/versions$/,
      aggregatesHandlers.handleProfileVersions,
    ),
    authRoute(
      'GET',
      /^\/api\/aggregates\/(\d+)\/profile\/versions\/diff$/,
      aggregatesHandlers.handleProfileVersionDiff,
    ),
    authRoute(
      'POST',
      /^\/api\/aggregates\/(\d+)\/profile\/versions\/(\d+)\/restore$/,
      aggregatesHandlers.handleProfileRestore,
    ),
    authRoute(
      'GET',
      /^\/api\/aggregates\/(\d+)\/ai-budget$/,
      aggregatesHandlers.handleGetAggregateAiBudget,
    ),
    authRoute(
      'PUT',
      /^\/api\/aggregates\/(\d+)\/ai-budget$/,
      aggregatesHandlers.handleUpdateAggregateAiBudget,
    ),
    authRoute('PUT', /^\/api\/aggregates\/(\d+)$/, aggregatesHandlers.handleUpdateAggregate),
    authRoute(
      'PATCH',
      /^\/api\/aggregates\/(\d+)\/enabled$/,
      aggregatesHandlers.handleSetAggregateEnabled,
    ),
    authRoute('DELETE', /^\/api\/aggregates\/(\d+)$/, aggregatesHandlers.handleDeleteAggregate),
  ];
}

/**
 * 内容快照清除路由：追加在绝对路由表末尾，不改变既有路由的绝对索引
 * （156 条快照契约只追加、不重排）。
 */
export function createAggregateContentCacheRoutes(handlers) {
  const { aggregatesHandlers } = handlers;
  return [
    authRoute(
      'DELETE',
      /^\/api\/aggregates\/(\d+)\/content-cache$/,
      aggregatesHandlers.handleClearAggregateContentCache,
    ),
  ];
}
