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

function jsonBuffer(body) {
  return Buffer.from(JSON.stringify(body), 'utf8');
}

function finishEarly(
  rawReq,
  rawRes,
  baseHeaders,
  status,
  body,
  headers = {},
  { destroy = false } = {},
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

function denyEndpoint(rawReq, rawRes, baseHeaders, endpoint) {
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

function closeExpiredStream(state, entry, rawRes, heartbeat) {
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

function openSse(rawReq, rawRes, baseHeaders, parsed, endpoint, token, deps) {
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
  void rawReq;
}

async function readBody(rawReq) {
  const chunks = [];
  let size = 0;
  for await (const chunk of rawReq) {
    size += chunk.length;
    if (size > MCP_BODY_LIMIT) {
      const err = new Error('payload_too_large');
      err.code = 'payload_too_large';
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function rejectUnsupportedType(rawReq, rawRes, baseHeaders) {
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

function rejectDeclaredTooLarge(rawReq, rawRes, baseHeaders) {
  const declared = Number(rawReq.headers['content-length'] || 0);
  if (!(declared > MCP_BODY_LIMIT)) return false;
  finishEarly(
    rawReq,
    rawRes,
    baseHeaders,
    413,
    rpcError(-32600, 'Payload Too Large', 'payload_too_large'),
    {},
    { destroy: true },
  );
  return true;
}

async function readJsonMessage(rawReq, rawRes, baseHeaders) {
  let raw;
  try {
    raw = await readBody(rawReq);
  } catch (err) {
    if (err?.code === 'payload_too_large') {
      finishEarly(
        rawReq,
        rawRes,
        baseHeaders,
        413,
        rpcError(-32600, 'Payload Too Large', 'payload_too_large'),
        {},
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

function sendHandled(rawRes, baseHeaders, handled) {
  const headers = {};
  if (handled.retryAfter) headers['Retry-After'] = String(handled.retryAfter);
  sendRpc(rawRes, handled.status || 200, handled.error || handled.result, {
    ...baseHeaders,
    ...headers,
  });
}

async function handlePost(context, rawReq, rawRes, baseHeaders, ctx) {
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
  const handled = await context.messages(body.message, ctx).catch(() => ({
    error: rpcError(-32603, 'Internal error', 'internal_error'),
  }));
  if (handled.notification) {
    rawRes.writeHead(202, { ...baseHeaders, 'Cache-Control': 'no-store' });
    rawRes.end();
    return;
  }
  sendHandled(rawRes, baseHeaders, handled);
}

function resolveRequestEndpoint(rawReq, resolveEndpoint) {
  const pathname = rawPathname(rawReq.url);
  const parsed = parseMcpPath(pathname);
  const resolved = parsed ? resolveEndpoint(parsed) : { endpoint: null };
  return { parsed, endpoint: resolved.endpoint || null };
}

function guardMethod(rawReq, rawRes, baseHeaders) {
  const method = String(rawReq.method || '').toUpperCase();
  if (method === 'GET' || method === 'POST') return method;
  finishEarly(
    rawReq,
    rawRes,
    baseHeaders,
    405,
    rpcError(-32600, 'Method Not Allowed', 'method_not_allowed'),
    { Allow: 'GET, POST' },
  );
  return '';
}

function authenticateRequest(admin, audit, rawReq, rawRes, baseHeaders, endpoint, meta) {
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
      { 'WWW-Authenticate': 'Bearer' },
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

function createRequestContext(admin, endpoint, token, meta, rawRes) {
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

async function handleGateway(deps, rawReq, rawRes, meta) {
  const { ip = '', userAgent = '', requestId = '', baseHeaders = {} } = meta;
  const { parsed, endpoint } = resolveRequestEndpoint(rawReq, deps.resolveEndpoint);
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
  const token = authenticateRequest(deps.admin, deps.audit, rawReq, rawRes, baseHeaders, endpoint, {
    ip,
    userAgent,
    requestId,
  });
  if (!token) return;
  if (!endpoint.enabled) {
    denyEndpoint(rawReq, rawRes, baseHeaders, endpoint);
    return;
  }
  if (method === 'GET') {
    openSse(rawReq, rawRes, baseHeaders, parsed, endpoint, token, deps);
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

function decodeTimeout(admin, row) {
  try {
    return row ? Number(decodeMcpConfig(admin.crypto, row.config_cipher).timeout) || 60 : 60;
  } catch {
    return 60;
  }
}

/** 聚合自然到期：按端点行判断，由 SSE 心跳周期触发关流（无后台巡检）。 */
function endpointExpired(endpoint, clock) {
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
} = {}) {
  if (!admin || !state || !resolveEndpoint) throw new Error('createGatewayHandler 缺少依赖');
  const deps = {
    admin,
    state,
    audit,
    toolsList,
    messages,
    resolveEndpoint,
    clock,
    heartbeatMs: Number(heartbeatMs) > 0 ? Number(heartbeatMs) : MCP_SSE_HEARTBEAT_MS,
    isEndpointExpired: (endpoint) => endpointExpired(endpoint, clock),
  };
  return async function handleGatewayRequest(rawReq, rawRes, options = {}) {
    await handleGateway(deps, rawReq, rawRes, options);
  };
}

export { sendRpc, sendRpcError };
