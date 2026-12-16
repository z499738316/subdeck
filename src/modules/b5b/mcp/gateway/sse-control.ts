/*
 * B5b MCP SSE 流控制：并发流上限、连接频率限流、心跳持久化复核与关流。
 * 仅使用注入的 admin/state/audit/clock/limits；错误响应与既有 JSON-RPC 429 同形，不泄漏敏感值。
 */
import { isAggregateExpired } from '../../../../shared/aggregate-expiry.js';
import {
  MCP_SSE_CONNECT_IP_PER_MINUTE,
  MCP_SSE_CONNECT_TOKEN_PER_MINUTE,
  MCP_SSE_STREAM_LIMIT_PER_ENDPOINT,
  MCP_SSE_STREAM_LIMIT_PER_INSTANCE,
  MCP_SSE_STREAM_LIMIT_PER_TOKEN,
  MCP_SSE_STREAM_RETRY_AFTER_SECONDS,
} from '../constants.js';
import { rpcError } from './rpc.js';
import type { AdminService } from '../admin-service.js';
import type { McpEndpoint } from './paths.js';
import type { McpTokenRow } from '../repository.js';
import type { GatewayAuditService } from './audit.js';
import type { GatewayState } from './state.js';
import type { StreamEntry, StreamHeartbeat } from './state-streams.js';

export interface SseLimits {
  perToken: number;
  perEndpoint: number;
  perInstance: number;
  connectIpPerMinute: number;
  connectTokenPerMinute: number;
  retryAfterSeconds: number;
}

export const DEFAULT_SSE_LIMITS: SseLimits = Object.freeze({
  perToken: MCP_SSE_STREAM_LIMIT_PER_TOKEN,
  perEndpoint: MCP_SSE_STREAM_LIMIT_PER_ENDPOINT,
  perInstance: MCP_SSE_STREAM_LIMIT_PER_INSTANCE,
  connectIpPerMinute: MCP_SSE_CONNECT_IP_PER_MINUTE,
  connectTokenPerMinute: MCP_SSE_CONNECT_TOKEN_PER_MINUTE,
  retryAfterSeconds: MCP_SSE_STREAM_RETRY_AFTER_SECONDS,
});

function positiveInt(value: unknown, fallback: number) {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : fallback;
}

export function resolveSseLimits(partial?: Partial<SseLimits> | null): SseLimits {
  const input = partial && typeof partial === 'object' ? partial : {};
  return {
    perToken: positiveInt(input.perToken, DEFAULT_SSE_LIMITS.perToken),
    perEndpoint: positiveInt(input.perEndpoint, DEFAULT_SSE_LIMITS.perEndpoint),
    perInstance: positiveInt(input.perInstance, DEFAULT_SSE_LIMITS.perInstance),
    connectIpPerMinute: positiveInt(
      input.connectIpPerMinute,
      DEFAULT_SSE_LIMITS.connectIpPerMinute,
    ),
    connectTokenPerMinute: positiveInt(
      input.connectTokenPerMinute,
      DEFAULT_SSE_LIMITS.connectTokenPerMinute,
    ),
    retryAfterSeconds: positiveInt(input.retryAfterSeconds, DEFAULT_SSE_LIMITS.retryAfterSeconds),
  };
}

export interface SseControlContext {
  admin: AdminService;
  state: GatewayState;
  audit: GatewayAuditService;
  clock: () => number;
  heartbeatMs: number;
  limits: SseLimits;
}

export interface SseRequestMeta {
  ip?: unknown;
  userAgent?: unknown;
  requestId?: unknown;
}

export interface SseRawResponse {
  writeHead(status: number, headers: { [key: string]: unknown }): unknown;
  write(chunk: unknown): unknown;
  end(chunk?: unknown): unknown;
  on(event: string, listener: () => void): unknown;
}

function finishSseJson(
  rawRes: SseRawResponse,
  baseHeaders: { [key: string]: unknown },
  status: number,
  payload: unknown,
  headers: { [key: string]: unknown } = {},
) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  rawRes.writeHead(status, {
    ...baseHeaders,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...headers,
  });
  rawRes.end(body);
}

function auditRateLimited(
  ctx: SseControlContext,
  endpoint: McpEndpoint,
  token: McpTokenRow | null,
  meta: SseRequestMeta,
  detail: { scope: string; retryAfter: number; limit?: number },
) {
  ctx.audit.rateLimited(
    {
      endpoint,
      token,
      ip: meta.ip,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
    },
    { ...detail, method: 'GET' },
  );
}

function rejectRateLimited(
  rawRes: SseRawResponse,
  baseHeaders: { [key: string]: unknown },
  retryAfter: number,
) {
  finishSseJson(
    rawRes,
    baseHeaders,
    429,
    rpcError(-32000, 'Rate limited', 'rate_limited', { retry_after: retryAfter }),
    { 'Retry-After': String(retryAfter) },
  );
}

/** GET SSE 建立连接前按 IP 计数（在鉴权前）；超限返回 429 rate_limited。 */
export function enforceSseIpLimit(
  ctx: SseControlContext,
  rawRes: SseRawResponse,
  baseHeaders: { [key: string]: unknown },
  { endpoint, meta }: { endpoint: McpEndpoint; meta: SseRequestMeta },
) {
  const result = ctx.state.consumeSseConnectIp(
    meta.ip,
    Number(ctx.clock()),
    ctx.limits.connectIpPerMinute,
  );
  if (result.ok) return false;
  auditRateLimited(ctx, endpoint, null, meta, { scope: 'ip', retryAfter: result.retryAfter });
  rejectRateLimited(rawRes, baseHeaders, result.retryAfter);
  return true;
}

function streamLimitFailure(
  ctx: SseControlContext,
  tokenId: number,
  endpoint: McpEndpoint,
): { scope: string; limit: number } | null {
  const checks: Array<{ scope: string; limit: number; count: number }> = [
    {
      scope: 'token',
      limit: ctx.limits.perToken,
      count: ctx.state.countForToken(tokenId),
    },
    {
      scope: 'endpoint',
      limit: ctx.limits.perEndpoint,
      count: ctx.state.countForEndpoint(endpoint.type, endpoint.id),
    },
    {
      scope: 'instance',
      limit: ctx.limits.perInstance,
      count: ctx.state.streamCount(),
    },
  ];
  const failed = checks.find((item) => item.count >= item.limit);
  return failed ? { scope: failed.scope, limit: failed.limit } : null;
}

/** 鉴权/端点启用后：Token 连接限流与并发流上限（超限不注册流，返回 429）。 */
export function enforceSseTokenAndStreamLimits(
  ctx: SseControlContext,
  rawRes: SseRawResponse,
  baseHeaders: { [key: string]: unknown },
  { endpoint, token, meta }: { endpoint: McpEndpoint; token: McpTokenRow; meta: SseRequestMeta },
) {
  const now = Number(ctx.clock());
  const connect = ctx.state.consumeSseConnectToken(token.id, now, ctx.limits.connectTokenPerMinute);
  if (!connect.ok) {
    auditRateLimited(ctx, endpoint, token, meta, {
      scope: 'token',
      retryAfter: connect.retryAfter,
    });
    rejectRateLimited(rawRes, baseHeaders, connect.retryAfter);
    return true;
  }
  const failure = streamLimitFailure(ctx, token.id, endpoint);
  if (!failure) return false;
  const retryAfter = ctx.limits.retryAfterSeconds;
  auditRateLimited(ctx, endpoint, token, meta, {
    scope: failure.scope,
    limit: failure.limit,
    retryAfter,
  });
  finishSseJson(
    rawRes,
    baseHeaders,
    429,
    rpcError(-32000, 'Too Many Streams', 'stream_limit_exceeded', {
      limit: failure.limit,
      scope: failure.scope,
    }),
    { 'Retry-After': String(retryAfter) },
  );
  return true;
}

function endpointStillActive(
  admin: AdminService,
  endpoint: McpEndpoint,
  clock: () => number,
): boolean {
  if (endpoint.builtin) return Boolean(admin.builtinConfig.getMcpBuiltinEnabled());
  if (endpoint.type === 'resource') {
    const row = admin.repo.getResourceRow(endpoint.id);
    return Boolean(row && Number(row.enabled) === 1 && Number(row.direct_enabled) === 1);
  }
  const row = admin.repo.getAggregationRow(endpoint.id);
  return Boolean(
    row && Number(row.enabled) === 1 && !isAggregateExpired(row.expires_at, Number(clock())),
  );
}

/** 心跳周期重新读取持久化 Token/端点状态，返回关闭原因或 null（有效）。 */
export function sseCloseReason(
  admin: AdminService,
  entry: StreamEntry,
  endpoint: McpEndpoint,
  clock: () => number,
): string | null {
  const row = admin.tokens.getRow(entry.tokenId);
  if (!row) return 'token_revoked';
  if (entry.tokenHash && row.token_hash !== entry.tokenHash) return 'token_rotated';
  if (row.revoked_at || Number(row.enabled) === 0) return 'token_revoked';
  if (row.expires_at && Date.parse(row.expires_at) <= Number(clock())) return 'token_expired';
  if (String(row.endpoint_type) !== endpoint.type || Number(row.endpoint_id) !== endpoint.id) {
    return 'endpoint_disabled';
  }
  return endpointStillActive(admin, endpoint, clock) ? null : 'endpoint_disabled';
}

function closeSseEntry(
  ctx: SseControlContext,
  entry: StreamEntry,
  rawRes: SseRawResponse,
  heartbeat: StreamHeartbeat,
  reason: string,
) {
  ctx.state.writeEvent(entry, 'message', {
    jsonrpc: '2.0',
    method: 'notifications/tools/list_changed',
    params: { reason },
  });
  clearInterval(heartbeat);
  try {
    rawRes.end();
  } catch {
    /* 连接已断开 */
  }
  ctx.state.unregister(entry);
}

function heartbeatTick(
  ctx: SseControlContext,
  entry: StreamEntry,
  endpoint: McpEndpoint,
  rawRes: SseRawResponse,
  heartbeat: StreamHeartbeat,
) {
  try {
    const reason = sseCloseReason(ctx.admin, entry, endpoint, ctx.clock);
    if (reason) {
      closeSseEntry(ctx, entry, rawRes, heartbeat, reason);
      return;
    }
    rawRes.write(': keep-alive\n\n');
  } catch {
    clearInterval(heartbeat);
    try {
      rawRes.end();
    } catch {
      /* 连接已断开 */
    }
    ctx.state.unregister(entry);
  }
}

/** 建立 SSE 流：写 200 头与 endpoint 帧、注册流并挂心跳复核定时器。 */
export function openSseStream(
  ctx: SseControlContext,
  rawRes: SseRawResponse,
  baseHeaders: { [key: string]: unknown },
  {
    parsed,
    endpoint,
    token,
  }: { parsed: { path: string }; endpoint: McpEndpoint; token: McpTokenRow },
) {
  rawRes.writeHead(200, {
    ...baseHeaders,
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  rawRes.write(`event: endpoint\ndata: ${parsed.path}\n\n`);
  const entry = ctx.state.register(token.id, rawRes, {
    endpointType: endpoint.type,
    endpointId: endpoint.id,
    tokenHash: token.token_hash,
  });
  const heartbeat = setInterval(
    () => heartbeatTick(ctx, entry, endpoint, rawRes, heartbeat),
    ctx.heartbeatMs,
  );
  if (typeof heartbeat.unref === 'function') heartbeat.unref();
  entry.heartbeat = heartbeat;
  rawRes.on('close', () => clearInterval(heartbeat));
}
