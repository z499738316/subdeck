/*
 * MCP 上游限额常量（S6-6b-3 自 src/mcp-upstream.js 移出）：单一定义源，根门面只
 * re-export；所有值/字面写法与 base 逐字一致。
 */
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
