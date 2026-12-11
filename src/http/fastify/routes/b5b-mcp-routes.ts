/* B5b MCP 管理路由注册（只挂根 /api/v1）。 */
import { registerB5bMcpAggregationRoutes } from './b5b-mcp-aggregations-routes.js';
import { registerB5bMcpServerRoutes } from './b5b-mcp-servers-routes.js';
import { registerB5bMcpTokenRoutes } from './b5b-mcp-tokens-routes.js';

/** 注册面类型从三个子注册入口推导，保证门面与实现同源。 */
type ServerApp = Parameters<typeof registerB5bMcpServerRoutes>[0];
type ServerContext = Parameters<typeof registerB5bMcpServerRoutes>[1];
type AggregationApp = Parameters<typeof registerB5bMcpAggregationRoutes>[0];
type AggregationContext = Parameters<typeof registerB5bMcpAggregationRoutes>[1];
type TokenApp = Parameters<typeof registerB5bMcpTokenRoutes>[0];
type TokenContext = Parameters<typeof registerB5bMcpTokenRoutes>[1];

export function registerB5bMcpRoutes(
  app: ServerApp & AggregationApp & TokenApp,
  context: ServerContext & AggregationContext & TokenContext,
) {
  registerB5bMcpServerRoutes(app, context);
  registerB5bMcpAggregationRoutes(app, context);
  registerB5bMcpTokenRoutes(app, context);
}
