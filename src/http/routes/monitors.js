import { authRoute } from './route.js';

/*
 * 服务可用性监控路由（监控页 · 服务 tab）。
 * 管理面全部 authRoute；公开状态页 /status-page/<slug> 由请求入口单独处理，
 * 不进 /api 路由表。状态页设置固定路径在 :id 正则之前。
 */
export function createMonitorRoutes(handlers) {
  const { monitorHandlers } = handlers;
  return [
    authRoute('GET', '/api/monitors', monitorHandlers.handleListMonitors),
    authRoute('POST', '/api/monitors', monitorHandlers.handleCreateMonitor),
    authRoute('GET', '/api/monitors/status-page', monitorHandlers.handleGetStatusPage),
    authRoute('PUT', '/api/monitors/status-page', monitorHandlers.handleUpdateStatusPage),
    authRoute('POST', '/api/monitors/status-page/token', monitorHandlers.handleViewStatusPageToken),
    authRoute(
      'POST',
      '/api/monitors/status-page/rotate-token',
      monitorHandlers.handleRotateStatusPageToken,
    ),
    authRoute(
      'POST',
      '/api/monitors/status-page/reset-slug',
      monitorHandlers.handleResetStatusPageSlug,
    ),
    authRoute('POST', /^\/api\/monitors\/(\d+)\/pause$/, monitorHandlers.handlePauseMonitor),
    authRoute('POST', /^\/api\/monitors\/(\d+)\/resume$/, monitorHandlers.handleResumeMonitor),
    authRoute('POST', /^\/api\/monitors\/(\d+)\/target$/, monitorHandlers.handleViewMonitorTarget),
    authRoute('GET', /^\/api\/monitors\/(\d+)$/, monitorHandlers.handleMonitorDetail),
    authRoute('PUT', /^\/api\/monitors\/(\d+)$/, monitorHandlers.handleUpdateMonitor),
    authRoute('DELETE', /^\/api\/monitors\/(\d+)$/, monitorHandlers.handleDeleteMonitor),
  ];
}
