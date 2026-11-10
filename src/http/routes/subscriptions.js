// Sub-Store 订阅管理路由。
// 顺序是外部契约的一部分：只能追加，不能重排。
export function createSubscriptionRoutes(handlers) {
  const { subscriptionsHandlers } = handlers;
  return [
    {
      method: 'GET',
      path: '/api/substore/overview',
      auth: true,
      handler: subscriptionsHandlers.handleSubStoreOverview,
    },
    {
      method: 'GET',
      path: '/api/substore/subscriptions',
      auth: true,
      handler: subscriptionsHandlers.handleListSubStoreSubscriptions,
    },
    {
      method: 'POST',
      path: '/api/substore/subscriptions',
      auth: true,
      handler: subscriptionsHandlers.handleCreateSubStoreSubscription,
    },
    {
      method: 'POST',
      path: '/api/substore/subscriptions/preview',
      auth: true,
      handler: subscriptionsHandlers.handlePreviewSubStoreSubscription,
    },
    {
      method: 'POST',
      path: /^\/api\/substore\/subscriptions\/(.+)\/link$/,
      auth: true,
      handler: subscriptionsHandlers.handleCopySubStoreSubscriptionLink,
    },
    {
      method: 'PATCH',
      path: /^\/api\/substore\/subscriptions\/(.+)\/enabled$/,
      auth: true,
      handler: subscriptionsHandlers.handleSetSubStoreSubscriptionEnabled,
    },
    {
      method: 'GET',
      path: /^\/api\/substore\/subscriptions\/(.+)$/,
      auth: true,
      handler: subscriptionsHandlers.handleGetSubStoreSubscription,
    },
    {
      method: 'PUT',
      path: /^\/api\/substore\/subscriptions\/(.+)$/,
      auth: true,
      handler: subscriptionsHandlers.handleUpdateSubStoreSubscription,
    },
    {
      method: 'DELETE',
      path: /^\/api\/substore\/subscriptions\/(.+)$/,
      auth: true,
      handler: subscriptionsHandlers.handleDeleteSubStoreSubscription,
    },
  ];
}
