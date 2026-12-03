import { authRoute } from './route.js';

/*
 * 主机管理路由（监控页 · 主机 tab）。管理面全部 authRoute；公开上报与产物
 * 下载在 hosts-public.js，统一支持根路径与 /deck 前缀。
 */
export function createHostRoutes(handlers) {
  const { hostsHandlers } = handlers;
  return [
    authRoute('GET', '/api/hosts', hostsHandlers.handleListHosts),
    authRoute('POST', '/api/hosts', hostsHandlers.handleCreateHost),
    authRoute('POST', /^\/api\/hosts\/(\d+)\/rotate$/, hostsHandlers.handleRotateHostToken),
    authRoute('POST', /^\/api\/hosts\/(\d+)\/token$/, hostsHandlers.handleViewHostToken),
    authRoute(
      'POST',
      /^\/api\/hosts\/(\d+)\/install-command$/,
      hostsHandlers.handleHostInstallCommand,
    ),
    authRoute('PUT', /^\/api\/hosts\/(\d+)$/, hostsHandlers.handleUpdateHost),
    authRoute('DELETE', /^\/api\/hosts\/(\d+)$/, hostsHandlers.handleDeleteHost),
  ];
}
