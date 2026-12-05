/*
 * MCP 上游限额与版本常量（3.0-B5b 自旧 src/modules/mcp/upstream/constants.js 移植）。
 * 协议/服务版本复用 3.0 应用版本单源（infra/config VERSION），不新增版本位点。
 */
import { VERSION } from '../../../../infra/config.js';

export const MCP_PROTOCOL_VERSION = '2025-06-18';
export const MCP_SERVER_VERSION = VERSION;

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
export const MCP_REDIRECT_LIMIT = 3;
