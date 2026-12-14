/*
 * B5b MCP 契约公共 schema 门面：基础工具 + 响应视图/实体，纯常量。
 * 实现按职责拆到 b5b-mcp-base/view/entity-schemas.js，导出名保持不变。
 */
export {
  PAGINATION,
  PUBLIC_BASE_VIEW,
  HEALTH,
  arr,
  bool,
  int,
  nullable,
  num,
  obj,
  str,
} from './b5b-mcp-base-schemas.js';
export {
  MCP_AGGREGATION_VIEW,
  MCP_BUILTIN_SERVER_VIEW,
  MCP_MEMBER_VIEW,
  MCP_SERVER_VIEW,
} from './b5b-mcp-view-schemas.js';
export {
  CHECK_RESULT,
  DIFF,
  MCP_AGGREGATION_CHECK_RESULT,
  MCP_AGGREGATION_TOOL_VIEW,
  MCP_PROFILE_VIEW,
  MCP_RESOURCE_TOOL_VIEW,
  MCP_TOKEN_VIEW,
  MCP_TOOL_BASE,
  MCP_TOOL_CONFIG_VIEW,
  TOOL_PREVIEW_VIEW,
} from './b5b-mcp-entity-schemas.js';
