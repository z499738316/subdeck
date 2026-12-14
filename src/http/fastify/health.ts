/* 探活：GET/HEAD 返回版本；非读方法在 request-guards 预检前统一 405 + Allow + no-store（L3）。 */
import { VERSION } from '../../infra/config.js';

const HEALTH_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

/** Fastify 请求/回复 seam：本文件只读取方法并使用链式响应成员（运行期由 Fastify 注入）。 */
interface HealthRequest {
  method: string;
}

interface HealthReply {
  code(status: number): HealthReply;
  header(name: string, value: string): HealthReply;
  type(value: string): HealthReply;
  send(payload?: unknown): unknown;
}

interface HealthRouteOptions {
  method: string[];
  url: string;
  config: { auth: boolean };
  handler: (request: HealthRequest, reply: HealthReply) => Promise<unknown>;
}

/** Fastify 实例 seam：只使用 route 注册。 */
interface HealthApp {
  route(options: HealthRouteOptions): unknown;
}

export function registerHealth(app: HealthApp) {
  app.route({
    method: HEALTH_METHODS,
    url: '/health',
    config: { auth: false },
    handler: async (request, reply) => {
      if (!isReadMethod(request.method)) {
        return reply
          .code(405)
          .header('cache-control', 'no-store')
          .header('allow', 'GET, HEAD')
          .type('text/plain; charset=utf-8')
          .send('Method Not Allowed');
      }
      reply.header('cache-control', 'no-store').type('application/json; charset=utf-8');
      if (request.method === 'HEAD') return reply.code(200).send();
      return reply.code(200).send(JSON.stringify({ status: 'ok', version: VERSION }));
    },
  });
}

function isReadMethod(method: string) {
  return method === 'GET' || method === 'HEAD';
}
