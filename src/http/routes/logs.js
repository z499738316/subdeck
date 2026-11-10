// 流量统计与访问/审计日志路由；契约测试按 #149–#151 固定顺序。
// 顺序是外部契约的一部分：只能追加，不能重排。
export function createLogRoutes(handlers) {
  const { logsHandlers } = handlers;
  return [
    {
      method: 'GET',
      path: '/api/stats/traffic',
      auth: true,
      handler: logsHandlers.handleTrafficStats,
    },
    { method: 'GET', path: '/api/logs/access', auth: true, handler: logsHandlers.handleAccessLogs },
    { method: 'GET', path: '/api/logs/audit', auth: true, handler: logsHandlers.handleAuditLogs },
  ];
}
