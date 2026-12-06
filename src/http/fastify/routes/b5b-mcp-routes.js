/* B5b MCP 管理路由注册（只挂根 /api/v1）。 */
import { registerB5bMcpAggregationRoutes } from './b5b-mcp-aggregations-routes.js';
import { registerB5bMcpServerRoutes } from './b5b-mcp-servers-routes.js';
import { registerB5bMcpTokenRoutes } from './b5b-mcp-tokens-routes.js';

export function registerB5bMcpRoutes(app, context) {
  registerB5bMcpServerRoutes(app, context);
  registerB5bMcpAggregationRoutes(app, context);
  registerB5bMcpTokenRoutes(app, context);
}
