/*
 * MCP 上游传输（3.0-B5b）：注入式工厂。调用方传入 fetch/WebSocket/spawn、
 * dataDir 与时钟；stdio 并发/锁/冷却状态每实例一份，不读旧单例或全局实现。
 */
import { spawn } from 'node:child_process';
import {
  MCP_CALL_TIMEOUT_DEFAULT_MS,
  MCP_CALL_TIMEOUT_MAX_MS,
  MCP_INIT_TIMEOUT_MS,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_VERSION,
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
import { createApi } from './api.js';
import { createTools, normalizeUpstreamTools } from './tools.js';
import type { ResolvedUpstreamDeps, UpstreamDeps } from './upstream-http.js';
import type { StdioState } from './session-stdio.js';

const DEFAULT_DEPENDENCIES = Object.freeze({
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

function resolveDeps(deps: UpstreamDeps): ResolvedUpstreamDeps {
  const fetchImpl = deps?.fetchImpl;
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('createMcpUpstream 需要注入 fetchImpl');
  }
  const WebSocketImpl =
    typeof deps.WebSocketImpl === 'function' ? deps.WebSocketImpl : globalThis.WebSocket;
  const spawnImpl = typeof deps.spawnImpl === 'function' ? deps.spawnImpl : spawn;
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  return Object.freeze({
    ...DEFAULT_DEPENDENCIES,
    ...deps,
    WebSocketImpl,
    spawnImpl,
    now,
  }) as ResolvedUpstreamDeps;
}

export function createMcpUpstream(deps: UpstreamDeps = {}) {
  const ctx = resolveDeps(deps);
  const stdioState: StdioState = { active: 0, locks: new Map(), restarts: new Map() };
  const tools = createTools(ctx, stdioState);
  return { ...createApi(ctx, tools), normalizeUpstreamTools };
}
