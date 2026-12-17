import { isHttpsRequest, HSTS_VALUE, PERMISSIONS_POLICY } from '../security.js';
import { REQUEST_ID_HEADER } from '../request-id.js';
import {
  internalErrorLogFields,
  moduleLogger,
  sanitizeInternalErrorMessage,
} from '../../../infra/logger.js';

/*
 * 外部冻结面（report/agent/i/status-page）的协议原生响应工具。
 * 只补齐旧入口已有的全局安全头与允许新增的 x-request-id/HSTS；不引入 3.0
 * JSON 错误体、CORS 或重定向。
 * 内部错误日志（500 出口共用）：只记脱敏 name/message/code/requestId。
 */

const ERROR_LOG_MODULE = 'http-errors';

export { sanitizeInternalErrorMessage };

export interface InternalErrorLike {
  name?: unknown;
  message?: unknown;
  code?: unknown;
}

export interface InternalRequestLike {
  id?: unknown;
}

/** 所有 500 出口统一日志：{ name, message, code, requestId }；sink 抛错不影响响应。 */
export function logInternalError(
  sink: unknown,
  error: InternalErrorLike | null | undefined,
  request: InternalRequestLike | null | undefined,
): void {
  const fields = internalErrorLogFields(error, request?.id);
  const record = { ...fields, requestId: fields.requestId ?? '' };
  try {
    if (typeof sink === 'function') sink(record);
    else moduleLogger(ERROR_LOG_MODULE).error('未处理的错误', record);
  } catch {
    // 日志失败不影响错误响应；不再递归记录。
  }
}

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
