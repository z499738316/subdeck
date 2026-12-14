/*
 * requestId（B1-AC-02）：
 * - 只透传 8–128 位 [A-Za-z0-9._-] 的入站 x-request-id，其余生成 UUID；
 * - 非法入站值不进入 request.id，也不会出现在响应头/错误体/日志；
 * - onRequest 最早写响应头；frameworkErrors 绕过 onSend，由错误出口手动补。
 */
import { randomUUID } from 'node:crypto';
import { fastifyRequestContext, requestContext } from '@fastify/request-context';

// 请求上下文只存 requestId；类型增强让 get/set 的键在编译期有真实类型。
declare module '@fastify/request-context' {
  interface RequestContextData {
    requestId: string;
  }
}

export const REQUEST_ID_HEADER = 'x-request-id';
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,128}$/;
export const REQUEST_ID_MAX_LENGTH = 128;

/** 入站请求 seam：只读取 headers。 */
interface RequestIdRequest {
  headers?: Record<string, unknown>;
}

/** reply seam：只使用 header 链式写头。 */
interface RequestIdReply {
  header(name: string, value: string): unknown;
}

/** Fastify 实例 seam：只使用插件注册与最早 onRequest hook。 */
interface RequestIdApp {
  register(plugin: unknown): Promise<unknown>;
  addHook(
    name: 'onRequest',
    handler: (request: { id: string }, reply: RequestIdReply) => Promise<void>,
  ): unknown;
}

function inboundRequestId(request: RequestIdRequest) {
  const raw = request?.headers?.[REQUEST_ID_HEADER];
  if (typeof raw !== 'string') return null;
  return REQUEST_ID_PATTERN.test(raw) ? raw : null;
}

export function genReqId(request: RequestIdRequest) {
  return inboundRequestId(request) || randomUUID();
}

export function applyRequestIdHeader(reply: RequestIdReply, request: { id?: unknown }) {
  const id = request?.id;
  if (typeof id === 'string' && id) reply.header(REQUEST_ID_HEADER, id);
}

/** 当前请求上下文里的 requestId；非请求上下文返回 undefined。 */
export function currentRequestId() {
  return requestContext.get('requestId');
}

export async function registerRequestId(app: RequestIdApp) {
  await app.register(fastifyRequestContext);
  app.addHook('onRequest', async (request, reply) => {
    requestContext.set('requestId', request.id);
    applyRequestIdHeader(reply, request);
  });
}
