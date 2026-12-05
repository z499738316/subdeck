/*
 * B5b `/mcp` Fastify 插件：根路径逐方法显式注册（GET/POST 协议处理，其余 405），
 * 未注册的方法（TRACE/PROPFIND 等）由 notFound 兜底复用同一协议处理器；
 * onRequest 在 body 解析前 hijack；不随 `/deck` 双挂载，不进 OpenAPI。
 */
import { resolveClientIp } from '../../../../infra/client-ip.js';
import { externalBaseHeaders } from './headers.js';
import { rpcError } from './rpc.js';

const MCP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

function sanitizeUserAgent(value) {
  const text = String(value || '');
  let output = '';
  for (const ch of text) {
    if (ch >= ' ' && ch !== '\u007f') output += ch;
    if (output.length >= 300) break;
  }
  return output;
}

function protocol500(request, raw) {
  if (raw.headersSent) {
    try {
      raw.destroy();
    } catch {
      /* ignore */
    }
    return;
  }
  const payload = Buffer.from(
    JSON.stringify(rpcError(-32603, 'Internal error', 'internal_error')),
    'utf8',
  );
  raw.writeHead(500, {
    ...externalBaseHeaders(request),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
  });
  raw.end(payload);
}

/**
 * 协议处理器适配：路由 onRequest 与 notFound 兜底共用，保证任意方法都返回
 * 旧协议 JSON（405/404），而不是外层 text/plain 404。
 */
export function createMcpProtocolHandler(gateway) {
  if (!gateway || typeof gateway.handler !== 'function') {
    throw new Error('createMcpProtocolHandler 需要 gateway.handler');
  }
  return async function handleProtocolRequest(request, reply) {
    reply.hijack();
    try {
      await gateway.handler(request.raw, reply.raw, {
        ip: resolveClientIp(request.raw),
        userAgent: sanitizeUserAgent(request.raw.headers?.['user-agent']),
        requestId: String(request.id || ''),
        baseHeaders: externalBaseHeaders(request),
      });
    } catch {
      protocol500(request, reply.raw);
    }
  };
}

export function registerB5bMcpGateway(app, { gateway, handleProtocolRequest } = {}) {
  const onRequest = handleProtocolRequest || createMcpProtocolHandler(gateway);
  const route = {
    config: { auth: false, external: true, accessLog: false },
    handler: async () => {},
    onRequest,
  };
  for (const method of MCP_METHODS) {
    app.route({ method, url: '/mcp', ...route });
    app.route({ method, url: '/mcp/*', ...route });
  }
}
