import { authRoute } from './route.js';

/*
 * 长期指标查询路由（管理员会话）。
 * 只接受 GET；prompt/参数由 handler 固定校验，不接受任意 PromQL。
 * 追加在路由表尾部，保持既有路由绝对索引不变。
 */
export function createMetricsRoutes(handlers) {
  const { metricsHandlers } = handlers;
  return [
    authRoute('GET', /^\/api\/hosts\/(\d+)\/metrics$/, metricsHandlers.handleHostMetrics),
    authRoute('GET', /^\/api\/monitors\/(\d+)\/metrics$/, metricsHandlers.handleMonitorMetrics),
  ];
}
