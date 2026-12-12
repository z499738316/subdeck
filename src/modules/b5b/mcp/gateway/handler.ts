/*
 * B5b MCP 网关协议处理器（逐字节冻结 2.x 行为）：
 * 判定顺序：路径解析 → 端点解析 → 方法守卫 → 认证 → 端点绑定 → 启停 →
 * Content-Type → 大小 → JSON 解析。GET 永远 SSE，POST 永远 JSON；其他方法 405。
 * 响应走原始 res，不经过 3.0 错误体/CSRF/body parser。
 * 处理器流程按判定段落拆成模块顶层小函数，createGatewayHandler 只做依赖绑定。
 */
import { MCP_BODY_LIMIT, MCP_SSE_HEARTBEAT_MS } from '../constants.js';
import { decodeMcpConfig } from '../config.js';
import { isAggregateExpired } from '../../../../shared/aggregate-expiry.js';
import { parseMcpPath, rawPathname } from './paths.js';
import { rpcError, sendRpc, sendRpcError } from './rpc.js';
import type { AdminService } from '../admin-service.js';
import type { McpAggregationRow, McpAggregationServerRow, McpServerRow } from '../repository.js';
import type { McpTokenRow } from '../repository.js';
import type { GatewayAuditService } from './audit.js';
import type { EndpointResolver, McpEndpoint, McpPath } from './paths.js';
import type { RpcHandledResponse } from './rpc.js';
import type { GatewayState } from './state.js';
import type { StreamEntry, StreamHeartbeat } from './state-streams.js';

/** Fastify 原始请求 seam（3.0 路由以 JS 注入；只声明网关用到的成员）。 */
export interface RawRequest {
  url?: unknown;
  method?: unknown;
  headers: { [key: string]: string | string[] };
  readableEnded?: boolean;
  socket?: { encrypted?: unknown } | null;
  destroy(): void;
  resume(): void;
  [Symbol.asyncIterator](): AsyncIterator<Buffer>;
}

/** 原始响应 seam（writeHead/write/end 与 close 生命周期）。 */
export interface RawResponse {
  headersSent: boolean;
  writeHead(status: number, headers: { [key: string]: unknown }): unknown;
  write(chunk: unknown): unknown;
  end(chunk?: unknown, callback?: () => void): unknown;
  on(event: string, listener: () => void): unknown;
  once(event: string, listener: () => void): unknown;
  destroy?(): void;
}

/** 路由层传入的请求元信息（IP/UA/请求 ID/基础安全头）。 */
export interface GatewayMeta {
  ip?: unknown;
  userAgent?: unknown;
  requestId?: unknown;
  baseHeaders?: { [key: string]: unknown };
}

/** 单次请求上下文（handler 构造，messages/tools-list/tools-call 共享）。 */
export interface GatewayRequestContext {
  endpoint: McpEndpoint;
  token: McpTokenRow;
  ip?: unknown;
  userAgent?: unknown;
  requestId?: unknown;
  signal?: AbortSignal;
  timeoutSeconds?: number;
  params?: { [key: string]: unknown };
  forceRefresh?: unknown;
}

/** JSON-RPC 消息处理器（messages 模块产物）。 */
export type RpcMessageHandler = (
  message: unknown,
  ctx: GatewayRequestContext,
) => Promise<RpcHandledResponse>;

/** handler 依赖绑定。 */
interface GatewayHandlerDeps {
  admin: AdminService;
  state: GatewayState;
  audit: GatewayAuditService;
  toolsList: unknown;
  messages: RpcMessageHandler;
  resolveEndpoint: EndpointResolver;
  clock: () => number;
  heartbeatMs: number;
  isEndpointExpired: (endpoint: McpEndpoint) => boolean;
}

/** createGatewayHandler 入参（组合根注入）。 */
export interface GatewayHandlerOptions {
  admin?: AdminService;
  state?: GatewayState;
  audit?: GatewayAuditService;
  toolsList?: unknown;
  messages?: RpcMessageHandler;
  resolveEndpoint?: EndpointResolver;
  clock?: () => number;
  heartbeatMs?: unknown;
}

function jsonBuffer(body: unknown) {
  return Buffer.from(JSON.stringify(body), 'utf8');
}

function finishEarly(
  rawReq: RawRequest,
  rawRes: RawResponse,
  baseHeaders: { [key: string]: unknown },
  status: number,
  body: unknown,
  {
    headers = {},
    destroy = false,
  }: { headers?: { [key: string]: unknown }; destroy?: boolean } = {},
) {
  const payload = jsonBuffer(body);
  rawRes.writeHead(status, {
    ...baseHeaders,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
    ...headers,
  });
  rawRes.end(payload, () => {
    try {
      if (destroy) rawReq.destroy();
      else if (!rawReq.readableEnded) rawReq.resume();
    } catch {
      /* 连接已断开 */
    }
  });
}

function denyEndpoint(
  rawReq: RawRequest,
  rawRes: RawResponse,
  baseHeaders: { [key: string]: unknown },
  endpoint: McpEndpoint,
) {
  const builtin = Boolean(endpoint?.builtin);
  finishEarly(
    rawReq,
    rawRes,
    baseHeaders,
    403,
    rpcError(
      -32003,
      builtin ? 'Server disabled' : 'Endpoint disabled',
      builtin ? 'server_disabled' : 'endpoint_disabled',
    ),
  );
}

function closeExpiredStream(
  state: GatewayState,
  entry: StreamEntry,
  rawRes: RawResponse,
  heartbeat: StreamHeartbeat,
) {
  state.writeEvent(entry, 'message', {
    jsonrpc: '2.0',
    method: 'notifications/tools/list_changed',
    params: { reason: 'endpoint_disabled' },
  });
  clearInterval(heartbeat);
  try {
    rawRes.end();
  } catch {
    /* 连接已断开 */
  }
  state.unregister(entry);
}

function openSse(
  rawRes: RawResponse,
  baseHeaders: { [key: string]: unknown },
  {
    parsed,
    endpoint,
    token,
    deps,
  }: { parsed: McpPath; endpoint: McpEndpoint; token: McpTokenRow; deps: GatewayHandlerDeps },
) {
  rawRes.writeHead(200, {
    ...baseHeaders,
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  rawRes.write(`event: endpoint\ndata: ${parsed.path}\n\n`);
  const entry = deps.state.register(token.id, rawRes, {
    endpointType: endpoint.type,
    endpointId: endpoint.id,
  });
  const heartbeat = setInterval(() => {
    try {
      if (deps.isEndpointExpired(endpoint)) {
        closeExpiredStream(deps.state, entry, rawRes, heartbeat);
        return;
      }
      rawRes.write(': keep-alive\n\n');
    } catch {
      clearInterval(heartbeat);
      deps.state.unregister(entry);
    }
  }, deps.heartbeatMs);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();
  entry.heartbeat = heartbeat;
  rawRes.on('close', () => clearInterval(heartbeat));
}

async function readBody(rawReq: RawRequest) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of rawReq) {
    size += chunk.length;
    if (size > MCP_BODY_LIMIT) {
      const err: Error & { code?: string } = new Error('payload_too_large');
      err.code = 'payload_too_large';
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function rejectUnsupportedType(
  rawReq: RawRequest,
  rawRes: RawResponse,
  baseHeaders: { [key: string]: unknown },
) {
  const contentType = String(rawReq.headers['content-type'] || '');
  if (/^application\/json\b/i.test(contentType)) return false;
  finishEarly(
    rawReq,
    rawRes,
    baseHeaders,
    415,
    rpcError(-32700, 'Unsupported Media Type', 'unsupported_media_type'),
  );
  return true;
}

function rejectDeclaredTooLarge(
  rawReq: RawRequest,
  rawRes: RawResponse,
  baseHeaders: { [key: string]: unknown },
) {
  const declared = Number(rawReq.headers['content-length'] || 0);
  if (!(declared > MCP_BODY_LIMIT)) return false;
  finishEarly(
    rawReq,
    rawRes,
    baseHeaders,
    413,
    rpcError(-32600, 'Payload Too Large', 'payload_too_large'),
    { destroy: true },
  );
  return true;
}

async function readJsonMessage(
  rawReq: RawRequest,
  rawRes: RawResponse,
  baseHeaders: { [key: string]: unknown },
): Promise<{ handled?: boolean; message?: unknown }> {
  let raw: string;
  try {
    raw = await readBody(rawReq);
  } catch (raw) {
    // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 code。
    const err = raw as { code?: unknown } | null | undefined;
    if (err?.code === 'payload_too_large') {
      finishEarly(
        rawReq,
        rawRes,
        baseHeaders,
        413,
        rpcError(-32600, 'Payload Too Large', 'payload_too_large'),
        { destroy: true },
      );
      return { handled: true };
    }
    throw err;
  }
  try {
    return { message: JSON.parse(raw) };
  } catch {
    finishEarly(rawReq, rawRes, baseHeaders, 200, rpcError(-32700, 'Parse error', 'parse_error'));
    return { handled: true };
  }
}

function sendHandled(
  rawRes: RawResponse,
  baseHeaders: { [key: string]: unknown },
  handled: RpcHandledResponse,
) {
  const headers: { [key: string]: unknown } = {};
  if (handled.retryAfter) headers['Retry-After'] = String(handled.retryAfter);
  sendRpc(rawRes, handled.status || 200, handled.error || handled.result, {
    ...baseHeaders,
    ...headers,
  });
}

async function handlePost(
  context: { messages: RpcMessageHandler },
  rawReq: RawRequest,
  rawRes: RawResponse,
  baseHeaders: { [key: string]: unknown },
  ctx: GatewayRequestContext,
) {
  if (rejectUnsupportedType(rawReq, rawRes, baseHeaders)) return;
  if (rejectDeclaredTooLarge(rawReq, rawRes, baseHeaders)) return;
  const body = await readJsonMessage(rawReq, rawRes, baseHeaders);
  if (body.handled) return;
  if (Array.isArray(body.message)) {
    finishEarly(
      rawReq,
      rawRes,
      baseHeaders,
      400,
      rpcError(-32600, 'Invalid Request', 'invalid_request'),
    );
    return;
  }
  const handled = await context.messages(body.message, ctx).catch((): RpcHandledResponse => ({
    error: rpcError(-32603, 'Internal error', 'internal_error'),
  }));
  if (handled.notification) {
    rawRes.writeHead(202, { ...baseHeaders, 'Cache-Control': 'no-store' });
    rawRes.end();
    return;
  }
  sendHandled(rawRes, baseHeaders, handled);
}

function resolveRequestEndpoint(
  rawReq: RawRequest,
  resolveEndpoint: EndpointResolver,
): { parsed: McpPath; endpoint: McpEndpoint | null } | { parsed: null; endpoint: null } {
  const pathname = rawPathname(rawReq.url);
  const parsed = parseMcpPath(pathname);
  if (!parsed) return { parsed: null, endpoint: null };
  return { parsed, endpoint: resolveEndpoint(parsed).endpoint || null };
}

function guardMethod(
  rawReq: RawRequest,
  rawRes: RawResponse,
  baseHeaders: { [key: string]: unknown },
) {
  const method = String(rawReq.method || '').toUpperCase();
  if (method === 'GET' || method === 'POST') return method;
  finishEarly(
    rawReq,
    rawRes,
    baseHeaders,
    405,
    rpcError(-32600, 'Method Not Allowed', 'method_not_allowed'),
    { headers: { Allow: 'GET, POST' } },
  );
  return '';
}

function authenticateRequest(
  admin: AdminService,
  audit: GatewayAuditService,
  rawReq: RawRequest,
  rawRes: RawResponse,
  baseHeaders: { [key: string]: unknown },
  {
    endpoint,
    meta,
  }: {
    endpoint: McpEndpoint;
    meta: { ip?: unknown; userAgent?: unknown; requestId?: unknown };
  },
) {
  const { ip, userAgent, requestId } = meta;
  const method = String(rawReq.method || '').toUpperCase();
  const auth = admin.tokens.authenticate(rawReq.headers);
  if (!auth.ok) {
    audit.denied(
      { endpoint, token: null, ip, userAgent, requestId },
      { reason: auth.reason, method },
    );
    finishEarly(
      rawReq,
      rawRes,
      baseHeaders,
      401,
      rpcError(-32001, 'Unauthorized', 'unauthorized'),
      { headers: { 'WWW-Authenticate': 'Bearer' } },
    );
    return null;
  }
  const token = auth.token;
  if (String(token.endpoint_type) !== endpoint.type || Number(token.endpoint_id) !== endpoint.id) {
    audit.denied(
      { endpoint, token, ip, userAgent, requestId },
      { reason: 'token_endpoint_mismatch', method },
    );
    finishEarly(
      rawReq,
      rawRes,
      baseHeaders,
      403,
      rpcError(-32003, 'Token endpoint mismatch', 'token_endpoint_mismatch'),
    );
    return null;
  }
  return token;
}

function createRequestContext(
  admin: AdminService,
  endpoint: McpEndpoint,
  token: McpTokenRow,
  meta: { ip?: unknown; userAgent?: unknown; requestId?: unknown },
  rawRes: RawResponse,
): GatewayRequestContext {
  const controller = new AbortController();
  rawRes.once('close', () => controller.abort());
  return {
    endpoint,
    token,
    ip: meta.ip,
    userAgent: meta.userAgent,
    requestId: meta.requestId,
    signal: controller.signal,
    timeoutSeconds: endpoint.builtin
      ? 60
      : Math.min(300, Math.max(1, Number(decodeTimeout(admin, endpoint.row)) || 60)),
  };
}

async function handleGateway(
  deps: GatewayHandlerDeps,
  rawReq: RawRequest,
  rawRes: RawResponse,
  meta: GatewayMeta,
) {
  const { ip = '', userAgent = '', requestId = '', baseHeaders = {} } = meta;
  const resolution = resolveRequestEndpoint(rawReq, deps.resolveEndpoint);
  const { endpoint } = resolution;
  if (!endpoint) {
    finishEarly(
      rawReq,
      rawRes,
      baseHeaders,
      404,
      rpcError(-32004, 'Endpoint not found', 'endpoint_not_found'),
    );
    return;
  }
  const method = guardMethod(rawReq, rawRes, baseHeaders);
  if (!method) return;
  const token = authenticateRequest(deps.admin, deps.audit, rawReq, rawRes, baseHeaders, {
    endpoint,
    meta: { ip, userAgent, requestId },
  });
  if (!token) return;
  if (!endpoint.enabled) {
    denyEndpoint(rawReq, rawRes, baseHeaders, endpoint);
    return;
  }
  const { parsed } = resolution;
  if (method === 'GET') {
    openSse(rawRes, baseHeaders, { parsed, endpoint, token, deps });
    return;
  }
  const ctx = createRequestContext(
    deps.admin,
    endpoint,
    token,
    { ip, userAgent, requestId },
    rawRes,
  );
  await handlePost({ messages: deps.messages }, rawReq, rawRes, baseHeaders, ctx);
}

function decodeTimeout(
  admin: AdminService,
  row: McpServerRow | McpAggregationRow | McpAggregationServerRow | null | undefined,
) {
  try {
    return row ? Number(decodeMcpConfig(admin.crypto, row.config_cipher).timeout) || 60 : 60;
  } catch {
    return 60;
  }
}

/** 聚合自然到期：按端点行判断，由 SSE 心跳周期触发关流（无后台巡检）。 */
function endpointExpired(endpoint: McpEndpoint | null | undefined, clock: () => number) {
  if (endpoint?.type !== 'aggregation') return false;
  return isAggregateExpired(endpoint.row?.expires_at, Number(clock()));
}

export function createGatewayHandler({
  admin,
  state,
  audit,
  toolsList,
  messages,
  resolveEndpoint,
  clock = Date.now,
  heartbeatMs = MCP_SSE_HEARTBEAT_MS,
}: GatewayHandlerOptions = {}) {
  if (!admin || !state || !resolveEndpoint || !audit || !messages)
    throw new Error('createGatewayHandler 缺少依赖');
  const deps: GatewayHandlerDeps = {
    admin,
    state,
    audit,
    toolsList,
    messages,
    resolveEndpoint,
    clock,
    heartbeatMs: Number(heartbeatMs) > 0 ? Number(heartbeatMs) : MCP_SSE_HEARTBEAT_MS,
    isEndpointExpired: (endpoint: McpEndpoint) => endpointExpired(endpoint, clock),
  };
  return async function handleGatewayRequest(
    rawReq: RawRequest,
    rawRes: RawResponse,
    options: GatewayMeta = {},
  ) {
    await handleGateway(deps, rawReq, rawRes, options);
  };
}

export { sendRpc, sendRpcError };
