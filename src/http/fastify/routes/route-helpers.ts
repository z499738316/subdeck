/* B3a 路由公共响应 helper：统一 {data} 包裹、no-store、JSON charset。 */
import { EMPTY_BODY } from '../contracts/holiday-contracts.js';

/** Fastify reply seam：本文件只使用这些响应成员（运行期由 Fastify 注入）。 */
interface RouteReply {
  header(name: string, value: string): RouteReply;
  type(value: string): RouteReply;
  code(status: number): RouteReply;
  send(payload?: unknown): unknown;
}

export const EmptyBodySchema = EMPTY_BODY;

export function sendData(reply: RouteReply, data: unknown, status = 200) {
  return sendBody(reply, { data }, status);
}

export function sendBody(reply: RouteReply, body: unknown, status = 200) {
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.code(status).send(body);
}

export function sendNoContent(reply: RouteReply) {
  reply.header('Cache-Control', 'no-store');
  return reply.code(204).send();
}
