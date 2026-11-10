// 客户端状态、标签与引导路由。
// 顺序是外部契约的一部分：只能追加，不能重排。
export function createClientRoutes(handlers) {
  const { clientHandlers } = handlers;
  return [
    {
      method: 'GET',
      path: '/api/clients/status',
      auth: true,
      handler: clientHandlers.handleClientStatus,
    },
    {
      method: 'GET',
      path: '/api/clients/labels',
      auth: true,
      handler: clientHandlers.handleClientLabels,
    },
    {
      method: 'PUT',
      path: '/api/clients/labels',
      auth: true,
      handler: clientHandlers.handleUpdateClientLabels,
    },
    {
      method: 'GET',
      path: '/api/clients/guide',
      auth: true,
      handler: clientHandlers.handleClientGuide,
    },
    {
      method: 'POST',
      path: '/api/clients/guide/copy',
      auth: true,
      handler: clientHandlers.handleCopyClientGuide,
    },
  ];
}
