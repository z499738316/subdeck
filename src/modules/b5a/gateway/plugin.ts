/*
 * B5a `/ai` Fastify 插件：根路径逐方法显式注册，onRequest 在 body 解析前
 * hijack；只注册 `/ai`（4.1 起旧 `/cc` 全部 404），不进 OpenAPI，
 * config.external 让 B1 横切豁免。
 */
import { sendOpenAiError, AI_CORS_HEADERS, MAX_ASR_BODY_BYTES } from '../../ai-gateway/core.js';

const AI_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

/** Fastify 请求/响应 seam：只声明插件与 hijack 用到的成员（不新增 fastify 类型导入）。 */
interface AiRouteRawRequest {
  headers: Record<string, string | string[] | undefined>;
  url: string;
}

interface AiRouteRawReply {
  headersSent: boolean;
  writableEnded: boolean;
  writeHead(status: number, headers?: Record<string, string>): unknown;
  end(): unknown;
}

interface AiRouteReply {
  hijack(): void;
  raw: AiRouteRawReply;
}

interface AiRouteRequest {
  id?: unknown;
  raw: AiRouteRawRequest;
  headers: Record<string, string | string[] | undefined>;
}

type AiRouteHandler = (request: AiRouteRequest, reply: AiRouteReply) => unknown;

interface AiRouteOptions {
  method: string | string[];
  url: string;
  config?: unknown;
  handler: AiRouteHandler;
  onRequest?: AiRouteHandler;
}

interface AiRouteApp {
  route(options: AiRouteOptions): unknown;
}

/** 分发器 seam：由组合根注入（`/ai` 的 runDispatch）。 */
export type AiRouteDispatcher = (
  req: unknown,
  res: unknown,
  rawUrl: string,
  fastifyRequest: unknown,
) => unknown;

export function registerB5aAiRoutes(
  app: AiRouteApp,
  {
    dispatcher,
    reportInternalError,
  }: {
    dispatcher?: AiRouteDispatcher;
    reportInternalError?: (error: unknown, request: AiRouteRequest) => void;
  } = {},
) {
  if (typeof dispatcher !== 'function') throw new Error('registerB5aAiRoutes 需要 dispatcher');
  const send = async (request: AiRouteRequest, reply: AiRouteReply) => {
    reply.hijack();
    try {
      await dispatcher(request.raw, reply.raw, request.raw.url, request);
    } catch (error) {
      try {
        reportInternalError?.(error, request);
        if (!reply.raw.headersSent) {
          reply.raw.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        }
        reply.raw.end();
      } catch {
        /* 连接已断开 */
      }
    }
  };
  const route = {
    config: { auth: false, external: true, accessLog: false },
    handler: async () => {},
    onRequest: async (request: AiRouteRequest, reply: AiRouteReply) => {
      await send(request, reply);
    },
  };
  // ASR 是具体路由：先让 @fastify/multipart 的 content-type parser 运行，再 hijack。
  app.route({
    method: 'POST',
    url: '/ai/:slug/v1/audio/transcriptions',
    config: { auth: false, external: true, accessLog: false },
    onRequest: async (request: AiRouteRequest, reply: AiRouteReply) => {
      const declared = Number(request.headers['content-length']);
      if (Number.isFinite(declared) && declared > MAX_ASR_BODY_BYTES) {
        reply.hijack();
        sendOpenAiError(reply.raw, 413, '请求体过大', AI_CORS_HEADERS);
      }
    },
    handler: async (request: AiRouteRequest, reply: AiRouteReply) => {
      await send(request, reply);
    },
  });
  for (const method of AI_METHODS) {
    app.route({ method, url: '/ai', ...route });
    app.route({ method, url: '/ai/*', ...route });
  }
}
