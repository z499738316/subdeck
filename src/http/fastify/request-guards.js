/*
 * onRequest 请求准入（B1-AC-08），在鉴权之后、body 解析之前：
 * - 无效百分号/超限 query → 400 invalid_query（不消费 body）；
 * - 非空 body（Content-Length>0 或 Transfer-Encoding 存在）且基础 Content-Type
 *   不是 application/json 也不是显式注册的解析器类型 → 415 unsupported_media_type；
 * - 空 body + 任意/无类型允许，交给 preValidation 补 {}。
 */
import { sendApiError } from './errors.js';
import { QUERY_META } from './query-parser.js';

function headerValue(value) {
  return typeof value === 'string' ? value : '';
}

function contentTypeBase(value) {
  const raw = headerValue(value);
  if (!raw) return '';
  return raw.split(';')[0].trim().toLowerCase();
}

export function hasRequestBody(rawRequest) {
  const headers = rawRequest?.headers || {};
  if (headers['transfer-encoding'] !== undefined) return true;
  const rawLength = headers['content-length'];
  if (rawLength === undefined) return false;
  const length = Number(rawLength);
  if (!Number.isFinite(length)) return true;
  return length > 0;
}

const HEALTH_PATHS = new Set(['/health', '/deck/health']);

function rawPathname(rawUrl) {
  const value = typeof rawUrl === 'string' ? rawUrl : '';
  const query = value.indexOf('?');
  return query === -1 ? value : value.slice(0, query);
}

function isReadMethod(method) {
  const value = String(method || '').toUpperCase();
  return value === 'GET' || value === 'HEAD';
}

export function registerRequestGuards(app, { contentTypes = [] } = {}) {
  const allowed = new Set(contentTypes.map((item) => String(item).toLowerCase()));
  app.addHook('onRequest', async (request, reply) => {
    // 外部冻结面（report/agent/i/status-page/公开订阅）自行实现旧准入顺序与协议原生错误；
    // 只认逐条路由显式 config.external === true，禁止按前缀/正则放行 /api/*。
    if (request.routeOptions?.config?.external === true) return;
    // L3：/health 与 /deck/health 的非 GET/HEAD 必须先于 query/body 预检返回 405，
    // 不能因非法 query 先 400 或非 JSON body 先 415/413；GET/HEAD 语义不变。
    if (HEALTH_PATHS.has(rawPathname(request.raw?.url)) && !isReadMethod(request.method)) {
      reply
        .code(405)
        .header('cache-control', 'no-store')
        .header('allow', 'GET, HEAD')
        .type('text/plain; charset=utf-8')
        .send('Method Not Allowed');
      return reply;
    }
    // 访问 query 触发解析；parser 本身绝不抛错。
    const meta = request.query?.[QUERY_META];
    if (meta && meta.invalid.length > 0) {
      sendApiError(reply, request, { status: 400, code: 'invalid_query' });
      return reply;
    }
    if (typeof request.routeOptions?.url !== 'string') return;
    if (!hasRequestBody(request.raw)) return;
    const base = contentTypeBase(request.raw.headers?.['content-type']);
    if (base && allowed.has(base)) return;
    sendApiError(reply, request, { status: 415, code: 'unsupported_media_type' });
    return reply;
  });
}
