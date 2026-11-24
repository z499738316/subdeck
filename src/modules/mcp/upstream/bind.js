/*
 * MCP 上游工厂装配（S6-6b-3 自 src/mcp-upstream.js 移出）：冻结 deps 后导入期调用
 * createMcpUpstream 一次并解构导出 5 个函数；常量单一定义在 ./constants.js，
 * 协议/服务版本来自根门面 src/mcp-server.js（不反向 import src/mcp-upstream.js）。
 */
import { MCP_PROTOCOL_VERSION, MCP_SERVER_VERSION } from '../../../mcp-server.js';
import { createMcpUpstream } from './index.js';
import {
  MCP_CALL_TIMEOUT_DEFAULT_MS,
  MCP_CALL_TIMEOUT_MAX_MS,
  MCP_INIT_TIMEOUT_MS,
  MCP_SSE_ENDPOINT_WAIT_MS,
  MCP_SSE_MAX_RECONNECTS,
  MCP_SSE_RECONNECT_BACKOFF_MS,
  MCP_STDIO_MAX_CONCURRENCY,
  MCP_STDIO_MAX_RESTARTS,
  MCP_STDIO_OUTPUT_LIMIT,
  MCP_STDIO_RESTART_COOLDOWN_MS,
  MCP_UPSTREAM_BODY_LIMIT,
  MCP_UPSTREAM_MAX_TOOLS,
  MCP_UPSTREAM_SSE_EVENT_LIMIT,
} from './constants.js';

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
