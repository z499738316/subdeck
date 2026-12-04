/* B3a 路由公共响应 helper：统一 {data} 包裹、no-store、JSON charset。 */
import { EMPTY_BODY } from '../contracts/holiday-contracts.js';

export const EmptyBodySchema = EMPTY_BODY;

export function sendData(reply, data, status = 200) {
  return sendBody(reply, { data }, status);
}

export function sendBody(reply, body, status = 200) {
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.code(status).send(body);
}

export function sendNoContent(reply) {
  reply.header('Cache-Control', 'no-store');
  return reply.code(204).send();
}
