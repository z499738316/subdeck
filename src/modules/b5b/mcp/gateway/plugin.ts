/*
 * B5b `/mcp` Fastify 插件：根路径逐方法显式注册（GET/POST 协议处理，其余 405），
 * 未注册的方法（TRACE/PROPFIND 等）由 notFound 兜底复用同一协议处理器；
 * onRequest 在 body 解析前 hijack；只挂根路径，不进 OpenAPI。
 */
import { resolveClientIp } from '../../../../infra/client-ip.js';
import { externalBaseHeaders } from './headers.js';
import { rpcError } from './rpc.js';
import type { RawRequest, RawResponse } from './handler.js';
import type { SecurityHeadersRequest } from './headers.js';
import type { McpGateway } from './index.js';

const MCP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

/** Fastify 请求 seam（onRequest 注入；raw 为原始 IncomingMessage）。 */
interface FastifyRequestLike extends SecurityHeadersRequest {
  id?: unknown;
  raw: RawRequest;
}

/** Fastify reply seam（hijack 后直接写原始 res）。 */
interface FastifyReplyLike {
  raw: RawResponse;
  hijack(): void;
}

/** Fastify app seam（只声明 route 注册）。 */
interface FastifyAppLike {
  route(options: { [key: string]: unknown }): unknown;
}

function sanitizeUserAgent(value: unknown) {
  const text = String(value || '');
  let output = '';
  for (const ch of text) {
    if (ch >= ' ' && ch !== '\u007f') output += ch;
    if (output.length >= 300) break;
  }
  return output;
}

function protocol500(request: FastifyRequestLike, raw: RawResponse) {
  if (raw.headersSent) {
    try {
      // base 在 destroy 缺失时抛 TypeError 并被本 catch 吞掉；?. 直接跳过，等价。
      raw.destroy?.();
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
export function createMcpProtocolHandler(
  gateway: McpGateway | null | undefined,
  reportInternalError?: (error: unknown, request: FastifyRequestLike) => void,
) {
  if (!gateway) {
    throw new Error('createMcpProtocolHandler 需要 gateway.handler');
  }
  const handler = gateway.handler;
  if (typeof handler !== 'function') {
    throw new Error('createMcpProtocolHandler 需要 gateway.handler');
  }
  return async function handleProtocolRequest(
    request: FastifyRequestLike,
    reply: FastifyReplyLike,
  ) {
    reply.hijack();
    try {
      await handler(request.raw, reply.raw, {
        ip: resolveClientIp(request.raw),
        userAgent: sanitizeUserAgent(request.raw.headers?.['user-agent']),
        requestId: String(request.id || ''),
        baseHeaders: externalBaseHeaders(request),
      });
    } catch (error) {
      reportInternalError?.(error, request);
      protocol500(request, reply.raw);
    }
  };
}

export function registerB5bMcpGateway(
  app: FastifyAppLike,
  {
    gateway,
    handleProtocolRequest,
  }: {
    gateway?: McpGateway;
    handleProtocolRequest?: (request: FastifyRequestLike, reply: FastifyReplyLike) => Promise<void>;
  } = {},
) {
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
