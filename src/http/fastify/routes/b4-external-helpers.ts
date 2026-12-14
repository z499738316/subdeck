import { isHttpsRequest, HSTS_VALUE, PERMISSIONS_POLICY } from '../security.js';
import { REQUEST_ID_HEADER } from '../request-id.js';

/*
 * 外部冻结面（report/agent/i/status-page）的协议原生响应工具。
 * 只补齐旧入口已有的全局安全头与允许新增的 x-request-id/HSTS；不引入 3.0
 * JSON 错误体、CORS 或重定向。
 */

/** 外部面请求 seam：只读取 id / raw / raw.url 与 socket（安全头判定）。 */
interface ExternalRequest {
  id?: unknown;
  raw: {
    url?: string;
    headers?: Record<string, string | string[] | undefined>;
    socket?: { remoteAddress?: string; [key: symbol]: unknown };
    connection?: { remoteAddress?: string };
  };
}

/** 原始响应 seam（writeHead/end 及流式错误处理所需成员）。 */
interface RawResponseLike {
  headersSent?: boolean;
  writeHead(status: number, headers: Record<string, unknown>): unknown;
  end(payload?: unknown): unknown;
  destroy(): unknown;
}

export function externalBaseHeaders(request: ExternalRequest) {
  const headers: Record<string, unknown> = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': PERMISSIONS_POLICY,
  };
  if (request?.id) headers[REQUEST_ID_HEADER] = request.id;
  if (isHttpsRequest(request?.raw)) headers['Strict-Transport-Security'] = HSTS_VALUE;
  return headers;
}

export function sendJsonOld(
  request: ExternalRequest,
  raw: RawResponseLike,
  status: number,
  body: unknown,
  extraHeaders: Record<string, unknown> = {},
) {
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

export function sendTextExternal(
  request: ExternalRequest,
  raw: RawResponseLike,
  status: number,
  text: unknown,
  extraHeaders: Record<string, unknown> = {},
) {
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
export function wrapStatusPageResponse(request: ExternalRequest, raw: RawResponseLike) {
  return {
    writeHead(status: number, headers: Record<string, unknown>) {
      raw.writeHead(status, { ...externalBaseHeaders(request), ...headers });
      return this;
    },
    end(...args: unknown[]) {
      return raw.end(...args);
    },
  };
}

export function sendInternalErrorExternal(request: ExternalRequest, raw: RawResponseLike) {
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
