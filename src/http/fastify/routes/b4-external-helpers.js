import { isHttpsRequest, HSTS_VALUE, PERMISSIONS_POLICY } from '../security.js';
import { REQUEST_ID_HEADER } from '../request-id.js';

/*
 * 外部冻结面（report/agent/i/status-page）的协议原生响应工具。
 * 只补齐旧入口已有的全局安全头与允许新增的 x-request-id/HSTS；不引入 3.0
 * JSON 错误体、CORS 或重定向。
 */

export function externalBaseHeaders(request) {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': PERMISSIONS_POLICY,
  };
  if (request?.id) headers[REQUEST_ID_HEADER] = request.id;
  if (isHttpsRequest(request?.raw)) headers['Strict-Transport-Security'] = HSTS_VALUE;
  return headers;
}

export function sendJsonOld(request, raw, status, body, extraHeaders = {}) {
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  raw.writeHead(status, {
    ...externalBaseHeaders(request),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  raw.end(payload);
}

export function sendTextExternal(request, raw, status, text, extraHeaders = {}) {
  const payload = Buffer.from(String(text), 'utf8');
  raw.writeHead(status, {
    ...externalBaseHeaders(request),
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  raw.end(payload);
}

/** 状态页渲染器只依赖 writeHead/end；包裹一层以补全旧入口的全局安全头。 */
export function wrapStatusPageResponse(request, raw) {
  return {
    writeHead(status, headers) {
      raw.writeHead(status, { ...externalBaseHeaders(request), ...headers });
      return this;
    },
    end(...args) {
      return raw.end(...args);
    },
  };
}

export function sendInternalErrorExternal(request, raw) {
  if (raw.headersSent) {
    try {
      raw.destroy();
    } catch {
      /* 连接已断开 */
    }
    return;
  }
  sendTextExternal(request, raw, 500, 'Internal Server Error');
}

/** 去掉部署前缀 `/deck`，得到冻结面内部路径。 */
export function stripDeckPrefix(pathname) {
  if (typeof pathname !== 'string') return '/';
  if (pathname === '/deck') return '/';
  if (pathname.startsWith('/deck/')) return pathname.slice('/deck'.length);
  return pathname;
}
