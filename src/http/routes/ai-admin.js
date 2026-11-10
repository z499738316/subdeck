import { authRoute } from './route.js';

// AI 假日源、价格预览、连接测试、密码与聊天路由。
// 顺序是外部契约的一部分：只能追加，不能重排。
export function createAiAdminRoutes(handlers) {
  const {
    handleGetAiHolidays,
    handleSaveAiHolidays,
    handleResetAiHolidays,
    handleRefreshAiHolidays,
    handleUpdateAiHolidaySource,
    handleClearAiHolidayCache,
    handlePreviewAiPricing,
    handleTestAi,
    handleChangePassword,
    handleAiChat,
  } = handlers;
  return [
    authRoute('GET', '/api/settings/ai-holidays', handleGetAiHolidays),
    authRoute('PUT', '/api/settings/ai-holidays', handleSaveAiHolidays),
    authRoute('POST', '/api/settings/ai-holidays/reset', handleResetAiHolidays),
    authRoute('POST', '/api/settings/ai-holidays/refresh', handleRefreshAiHolidays),
    authRoute('PUT', '/api/settings/ai-holidays/source', handleUpdateAiHolidaySource),
    authRoute('DELETE', '/api/settings/ai-holidays/cache', handleClearAiHolidayCache),
    authRoute('POST', '/api/ai/pricing/preview', handlePreviewAiPricing),
    authRoute('POST', '/api/settings/ai/test', handleTestAi),
    authRoute('PUT', '/api/settings/password', handleChangePassword),
    authRoute('POST', '/api/ai/chat', handleAiChat),
  ];
}
