/*
 * 外部冻结面（report/agent/i/status-page）的框架级错误出口。
 *
 * Fastify 在路由匹配前抛出 FST_ERR_BAD_URL / FST_ERR_MAX_PARAM_LENGTH 时不会执行
 * onRequest/onSend，也不带路由 config.external；这里按原始 URL 的严格字面前缀
 * （含 `/deck` 前缀，禁止 `/api/*` 通配）识别外部面，按旧协议原生响应返回：
 * status-page 404 HTML、/i 404 文本或 405、report 404 JSON、agent 404 文本/JSON。
 */
import {
  externalBaseHeaders,
  sendJsonOld,
  sendTextExternal,
  stripDeckPrefix,
} from './routes/b4-external-helpers.js';
import { externalKindOfPathname, rawPathname } from './route-path.js';
import {
  STATUS_PAGE_404_HEADERS,
  STATUS_PAGE_NOT_FOUND_HTML,
} from '../../modules/monitor-services/public-status-page.js';

/** 由原始 URL 识别外部冻结面；非法百分号编码不影响字面前缀判断。 */
export function externalFrameworkKind(rawUrl) {
  return externalKindOfPathname(rawPathname(rawUrl));
}

function sendStatusPage404(request, raw) {
  const body = Buffer.from(STATUS_PAGE_NOT_FOUND_HTML, 'utf8');
  raw.writeHead(404, {
    ...externalBaseHeaders(request),
    ...STATUS_PAGE_404_HEADERS,
    'Content-Length': body.length,
  });
  raw.end(body);
}

/** 外部面框架错误按旧协议原生响应输出（不套 3.0 JSON）；逐方法保持旧语义。 */
export function sendExternalFrameworkError(kind, request, reply) {
  const raw = reply.raw;
  const method = String(request.method || '').toUpperCase();
  if (kind === 'status-page') return sendStatusPage404(request, raw);
  const pathname = stripDeckPrefix(rawPathname(request.raw?.url));
  if (kind === 'report') {
    return sendJsonOld(request, raw, 404, { error: { message: '接口不存在' } });
  }
  if (kind === 'install-link') {
    if (method !== 'GET') {
      return sendTextExternal(request, raw, 405, 'Method Not Allowed', { Allow: 'GET' });
    }
    return sendTextExternal(request, raw, 404, 'Not Found');
  }
  // agent：GET/HEAD 与通配路径 404 文本；精确两段路由的非读方法保持旧 404 JSON。
  const exactAssetShape = pathname.split('/').length === 6;
  if (method !== 'GET' && method !== 'HEAD' && exactAssetShape) {
    return sendJsonOld(request, raw, 404, { error: { message: '接口不存在' } });
  }
  return sendTextExternal(request, raw, 404, 'Not Found');
}
