// TVBox 体检路由。
// 顺序是外部契约的一部分：只能追加，不能重排。
export function createTvboxCheckRoutes(handlers) {
  const { tvboxCheckHandlers } = handlers;
  return [
    {
      method: 'GET',
      path: '/api/tvbox-checks/summary',
      auth: true,
      handler: tvboxCheckHandlers.handleTvboxCheckSummary,
    },
    {
      method: 'GET',
      path: '/api/tvbox-checks/runs',
      auth: true,
      handler: tvboxCheckHandlers.handleListTvboxCheckRuns,
    },
    {
      method: 'POST',
      path: '/api/tvbox-checks/runs',
      auth: true,
      handler: tvboxCheckHandlers.handleStartTvboxCheckRun,
    },
    {
      method: 'POST',
      path: /^\/api\/tvbox-checks\/runs\/([^/]+)\/cancel$/,
      auth: true,
      handler: tvboxCheckHandlers.handleCancelTvboxCheckRun,
    },
    {
      method: 'GET',
      path: /^\/api\/tvbox-checks\/runs\/([^/]+)$/,
      auth: true,
      handler: tvboxCheckHandlers.handleGetTvboxCheckDetail,
    },
  ];
}
