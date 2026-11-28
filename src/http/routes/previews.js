// TVBox 预览与 AI 模型测试/用量路由。
// 顺序是外部契约的一部分：只能追加，不能重排。
export function createPreviewRoutes(handlers) {
  const { tvboxCheckHandlers, handleTestAiModel, handleFetchAiModels, handleAiUsage } = handlers;
  return [
    {
      method: 'POST',
      path: '/api/tvbox/preview',
      auth: true,
      handler: tvboxCheckHandlers.handlePreviewTvbox,
    },
    { method: 'POST', path: '/api/ai/models/test', auth: true, handler: handleTestAiModel },
    { method: 'POST', path: '/api/ai/models/fetch', auth: true, handler: handleFetchAiModels },
    { method: 'GET', path: '/api/ai/usage', auth: true, handler: handleAiUsage },
  ];
}
