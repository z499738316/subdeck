// 设置查询、AI Key 揭示与更新路由；契约测试按 #136–#138 固定顺序。
// 顺序是外部契约的一部分：只能追加，不能重排。
export function createSettingsRoutes(handlers) {
  const { settingsHandlers } = handlers;
  return [
    {
      method: 'GET',
      path: '/api/settings',
      auth: true,
      handler: settingsHandlers.handleGetSettings,
    },
    {
      method: 'GET',
      path: '/api/settings/ai-key',
      auth: true,
      handler: settingsHandlers.handleRevealAiKey,
    },
    {
      method: 'PUT',
      path: '/api/settings',
      auth: true,
      handler: settingsHandlers.handleUpdateSettings,
    },
  ];
}
