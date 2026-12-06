/*
 * requestId（B1-AC-02）：
 * - 只透传 8–128 位 [A-Za-z0-9._-] 的入站 x-request-id，其余生成 UUID；
 * - 非法入站值不进入 request.id，也不会出现在响应头/错误体/日志；
 * - onRequest 最早写响应头；frameworkErrors 绕过 onSend，由错误出口手动补。
 */
import { randomUUID } from 'node:crypto';
import { fastifyRequestContext, requestContext } from '@fastify/request-context';

export const REQUEST_ID_HEADER = 'x-request-id';
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,128}$/;
export const REQUEST_ID_MAX_LENGTH = 128;

function inboundRequestId(request) {
  const raw = request?.headers?.[REQUEST_ID_HEADER];
  if (typeof raw !== 'string') return null;
  return REQUEST_ID_PATTERN.test(raw) ? raw : null;
}

export function genReqId(request) {
  return inboundRequestId(request) || randomUUID();
}

export function applyRequestIdHeader(reply, request) {
  const id = request?.id;
  if (typeof id === 'string' && id) reply.header(REQUEST_ID_HEADER, id);
}

/** 当前请求上下文里的 requestId；非请求上下文返回 undefined。 */
export function currentRequestId() {
  return requestContext.get('requestId');
}

export async function registerRequestId(app) {
  await app.register(fastifyRequestContext);
  app.addHook('onRequest', async (request, reply) => {
    requestContext.set('requestId', request.id);
    applyRequestIdHeader(reply, request);
  });
}
