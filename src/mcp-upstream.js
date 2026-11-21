/**
 * MCP 上游传输（http / sse / ws / stdio）。
 * 常量字面留根并经冻结 deps 注入，目录不反向引用门面。
 */
import { MCP_PROTOCOL_VERSION, MCP_SERVER_VERSION } from './mcp-server.js';
import { createMcpUpstream } from './modules/mcp/upstream/index.js';

export { MCP_REDIRECT_LIMIT, UpstreamError, toUpstreamError } from './modules/mcp/upstream-http.js';

export const MCP_INIT_TIMEOUT_MS = 10_000;
export const MCP_CALL_TIMEOUT_DEFAULT_MS = 60_000;
export const MCP_CALL_TIMEOUT_MAX_MS = 300_000;
export const MCP_UPSTREAM_BODY_LIMIT = 4 * 1024 * 1024;
export const MCP_UPSTREAM_SSE_EVENT_LIMIT = 1024 * 1024;
export const MCP_UPSTREAM_MAX_TOOLS = 1000;
export const MCP_STDIO_OUTPUT_LIMIT = 1024 * 1024;
export const MCP_STDIO_MAX_CONCURRENCY = 8;
export const MCP_STDIO_MAX_RESTARTS = 3;
export const MCP_STDIO_RESTART_COOLDOWN_MS = 30_000;
export const MCP_SSE_MAX_RECONNECTS = 2;
export const MCP_SSE_RECONNECT_BACKOFF_MS = 100;
export const MCP_SSE_ENDPOINT_WAIT_MS = 3000;

const MCP_UPSTREAM_DEPS = Object.freeze({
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
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_VERSION,
});
const upstreamImpl = createMcpUpstream(MCP_UPSTREAM_DEPS);

export const {
  SseSession,
  normalizeUpstreamTools,
  fetchUpstreamTools,
  callUpstreamTool,
  checkUpstream,
} = upstreamImpl;
