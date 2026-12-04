/* 探活：与旧入口一致，GET/HEAD 返回版本，其他方法 405 + Allow + no-store。 */
import { VERSION } from '../../infra/config.js';

const HEALTH_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

export function registerHealth(app) {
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

function isReadMethod(method) {
  return method === 'GET' || method === 'HEAD';
}
