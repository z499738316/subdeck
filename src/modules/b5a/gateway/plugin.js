/*
 * B5a `/cc` Fastify 插件：根路径逐方法显式注册，onRequest 在 body 解析前
 * hijack；不随 `/deck` 双挂载，不进 OpenAPI，config.external 让 B1 横切豁免。
 */
import { sendOpenAiError, AI_CORS_HEADERS, MAX_ASR_BODY_BYTES } from '../../ai-gateway/core.js';

const CC_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

export function registerB5aCcRoutes(app, { dispatcher } = {}) {
  if (typeof dispatcher !== 'function') throw new Error('registerB5aCcRoutes 需要 dispatcher');
  const send = async (request, reply) => {
    reply.hijack();
    try {
      await dispatcher(request.raw, reply.raw, request.raw.url, request);
    } catch {
      try {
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
    onRequest: async (request, reply) => {
      await send(request, reply);
    },
  };
  // ASR 是具体路由：先让 @fastify/multipart 的 content-type parser 运行，再 hijack。
  app.route({
    method: 'POST',
    url: '/cc/:slug/v1/audio/transcriptions',
    config: { auth: false, external: true, accessLog: false },
    onRequest: async (request, reply) => {
      const declared = Number(request.headers['content-length']);
      if (Number.isFinite(declared) && declared > MAX_ASR_BODY_BYTES) {
        reply.hijack();
        sendOpenAiError(reply.raw, 413, '请求体过大', AI_CORS_HEADERS);
      }
    },
    handler: async (request, reply) => {
      await send(request, reply);
    },
  });
  for (const method of CC_METHODS) {
    app.route({ method, url: '/cc', ...route });
    app.route({ method, url: '/cc/*', ...route });
    app.route({ method, url: '/ai', ...route });
    app.route({ method, url: '/ai/*', ...route });
  }
  app.route({
    method: 'POST',
    url: '/ai/:slug/v1/audio/transcriptions',
    config: { auth: false, external: true, accessLog: false },
    handler: async (request, reply) => send(request, reply),
  });
}
