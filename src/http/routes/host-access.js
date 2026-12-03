import { authRoute } from './route.js';

/*
 * 主机接入新方式的管理端路由（2.8.1）：一次性短链接生成、.sh 下载、离线包下载。
 * 追加在路由表尾部，避免改变既有路由的绝对索引；公开兑换路径 `/i/<id>`
 * （含 `/deck/i/<id>`）不在 /api 下，由 server.js 直接分发。
 */
export function createHostAccessRoutes(handlers) {
  const { hostsHandlers } = handlers;
  return [
    authRoute(
      'POST',
      /^\/api\/hosts\/(\d+)\/install-link$/,
      hostsHandlers.handleCreateHostInstallLink,
    ),
    authRoute(
      'GET',
      /^\/api\/hosts\/(\d+)\/install-script$/,
      hostsHandlers.handleDownloadHostInstallScript,
    ),
    authRoute(
      'GET',
      /^\/api\/hosts\/(\d+)\/offline-package$/,
      hostsHandlers.handleDownloadHostOfflinePackage,
    ),
  ];
}
