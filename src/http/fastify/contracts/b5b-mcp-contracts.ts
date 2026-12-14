/*
 * B5b MCP 管理面契约 registry（24 路径 / 37 操作，旧 39 注册表删除 2 条重复）：
 * SCHEMAS 合并与 ROUTES 再导出；ROUTES 定义在 b5b-mcp-routes-registry.js。
 */
import * as requestSchemas from './b5b-mcp-request-schemas.js';
import * as responseSchemas from './b5b-mcp-response-schemas.js';
import {
  DIFF,
  HEALTH,
  MCP_AGGREGATION_VIEW,
  MCP_BUILTIN_SERVER_VIEW,
  MCP_MEMBER_VIEW,
  MCP_PROFILE_VIEW,
  MCP_SERVER_VIEW,
  MCP_TOKEN_VIEW,
} from './b5b-mcp-common-schemas.js';

export { ROUTES } from './b5b-mcp-routes-registry.js';

const R = requestSchemas;

export const SCHEMAS = Object.freeze({
  ...requestSchemas,
  ...responseSchemas,
  McpServerView: MCP_SERVER_VIEW,
  McpBuiltinServerView: MCP_BUILTIN_SERVER_VIEW,
  McpMemberView: MCP_MEMBER_VIEW,
  McpAggregationView: MCP_AGGREGATION_VIEW,
  McpTokenView: MCP_TOKEN_VIEW,
  McpProfileView: MCP_PROFILE_VIEW,
  McpHealth: HEALTH,
  McpDiff: DIFF,
});

export { R };
