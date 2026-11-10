// 订阅体检路由。
// 顺序是外部契约的一部分：只能追加，不能重排。
export function createSubscriptionCheckRoutes(handlers) {
  const { subscriptionCheckHandlers } = handlers;
  return [
    {
      method: 'GET',
      path: '/api/subscription-checks',
      auth: true,
      handler: subscriptionCheckHandlers.handleSubscriptionCheckOverview,
    },
    {
      method: 'POST',
      path: '/api/subscription-checks/run-all',
      auth: true,
      handler: subscriptionCheckHandlers.handleRunAllSubscriptionChecks,
    },
    {
      method: 'GET',
      path: /^\/api\/subscription-checks\/run\/([^/]+)$/,
      auth: true,
      handler: subscriptionCheckHandlers.handleGetSubscriptionCheckRun,
    },
    {
      method: 'POST',
      path: /^\/api\/subscription-checks\/([^/]+)\/run$/,
      auth: true,
      handler: subscriptionCheckHandlers.handleRunSubscriptionCheck,
    },
    {
      method: 'GET',
      path: /^\/api\/subscription-checks\/([^/]+)$/,
      auth: true,
      handler: subscriptionCheckHandlers.handleSubscriptionCheckDetail,
    },
  ];
}
