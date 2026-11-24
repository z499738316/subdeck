/**
 * MCP 上游传输门面（S6-6b-3）。
 *
 * 限额常量单一定义在 src/modules/mcp/upstream/constants.js；冻结 deps、导入期
 * createMcpUpstream 调用与解构导出位于同目录 bind.js；HTTP/SSE/WS/stdio 实现仍在
 * src/modules/mcp/upstream/。根文件只做 re-export，21 项导出面不变。
 */
export {
  SseSession,
  normalizeUpstreamTools,
  fetchUpstreamTools,
  callUpstreamTool,
  checkUpstream,
} from './modules/mcp/upstream/bind.js';
export {
  MCP_INIT_TIMEOUT_MS,
  MCP_CALL_TIMEOUT_DEFAULT_MS,
  MCP_CALL_TIMEOUT_MAX_MS,
  MCP_UPSTREAM_BODY_LIMIT,
  MCP_UPSTREAM_SSE_EVENT_LIMIT,
  MCP_UPSTREAM_MAX_TOOLS,
  MCP_STDIO_OUTPUT_LIMIT,
  MCP_STDIO_MAX_CONCURRENCY,
  MCP_STDIO_MAX_RESTARTS,
  MCP_STDIO_RESTART_COOLDOWN_MS,
  MCP_SSE_MAX_RECONNECTS,
  MCP_SSE_RECONNECT_BACKOFF_MS,
  MCP_SSE_ENDPOINT_WAIT_MS,
} from './modules/mcp/upstream/constants.js';
export { MCP_REDIRECT_LIMIT, UpstreamError, toUpstreamError } from './modules/mcp/upstream-http.js';
