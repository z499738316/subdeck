import { authRoute } from './route.js';

// 家庭服务与状态页路由；契约测试按 #47–#58 固定顺序。
// 顺序是外部契约的一部分：只能追加，不能重排。
export function createFamilyRoutes(handlers) {
  const { familyHandlers } = handlers;
  return [
    authRoute('GET', '/api/family/services', familyHandlers.handleListFamilyServices),
    authRoute('POST', '/api/family/services', familyHandlers.handleCreateFamilyService),
    authRoute('GET', '/api/family/status', familyHandlers.handleFamilyStatus),
    authRoute('POST', '/api/family/check-all', familyHandlers.handleCheckAllFamilyServices),
    authRoute('PUT', '/api/family/status-page', familyHandlers.handleUpdateFamilyStatusPage),
    authRoute('POST', '/api/family/status-page/link', familyHandlers.handleFamilyStatusPageLink),
    authRoute('POST', '/api/family/status-page/clear', familyHandlers.handleFamilyStatusPageClear),
    authRoute('PUT', '/api/family/probe', familyHandlers.handleUpdateFamilyProbe),
    authRoute('GET', /^\/api\/family\/services\/(\d+)\/checks$/, familyHandlers.handleFamilyChecks),
    authRoute(
      'POST',
      /^\/api\/family\/services\/(\d+)\/check$/,
      familyHandlers.handleCheckFamilyService,
    ),
    authRoute('PUT', /^\/api\/family\/services\/(\d+)$/, familyHandlers.handleUpdateFamilyService),
    authRoute(
      'DELETE',
      /^\/api\/family\/services\/(\d+)$/,
      familyHandlers.handleDeleteFamilyService,
    ),
  ];
}
