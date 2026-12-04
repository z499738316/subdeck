/*
 * 统一错误出口（B1-AC-01/07）：
 * - 错误体固定 { error: { code, message, fieldErrors:[{path,message}], requestId, details? } }；
 * - 所有错误 JSON + no-store + x-request-id；fieldErrors 恒数组；
 * - 500 固定 internal_error 文案，日志只记 name/code/requestId；
 * - details 只允许 unknown_query_parameter 的 { parameter }；
 * - frameworkErrors 绕过 onSend，在错误出口内手动补安全头/requestId；
 * - 404/405 用“去 query → 解码一次”的 pathname 判定，405 只匹配显式 API 路由。
 */
import { HttpError } from '../../infra/errors.js';
import { moduleLogger } from '../../infra/logger.js';
import { applyRequestIdHeader } from './request-id.js';
import { applySecurityHeaders } from './security.js';

const LOG_MODULE = 'http-errors';
const API_ROUTE_PATTERN = /^\/(?:deck\/)?api(?:\/|$)/;
const CODE_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
// 与 fastify-app.js 注册的 routerOptions.maxParamLength 保持一致（单来源在本文件）。
export const MAX_PARAM_LENGTH = 4096;
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g; // eslint-disable-line no-control-regex -- 有意剥离 C0/DEL，防日志与响应注入

export const ERROR_MESSAGES = Object.freeze({
  invalid_json: '请求体不是合法 JSON',
  invalid_query: '查询参数不合法',
  unauthorized: '请先登录',
  invalid_credentials: '账号或密码错误',
  csrf_origin_mismatch: '请求来源校验未通过',
  forbidden: '没有访问权限',
  not_found: '接口不存在',
  method_not_allowed: '请求方法不被允许',
  conflict: '资源冲突',
  already_initialized: '服务已初始化，请直接登录',
  not_initialized: '服务尚未初始化',
  precondition_failed: '请求前置条件不满足',
  payload_too_large: '请求体过大',
  uri_too_long: '请求路径过长',
  unsupported_media_type: '不支持的请求内容类型',
  validation_failed: '请求参数校验未通过',
  unknown_query_parameter: '包含未知的查询参数',
  rate_limited: '尝试次数过多，请稍后再试',
  internal_error: '服务器内部错误',
  upstream_error: '上游服务错误',
  unavailable: '服务不可用',
  timeout: '上游服务超时',
});

export const DEFAULT_CODE_BY_STATUS = Object.freeze({
  400: 'invalid_query',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  405: 'method_not_allowed',
  409: 'conflict',
  412: 'precondition_failed',
  413: 'payload_too_large',
  414: 'uri_too_long',
  415: 'unsupported_media_type',
  422: 'validation_failed',
  429: 'rate_limited',
  500: 'internal_error',
  502: 'upstream_error',
  503: 'unavailable',
  504: 'timeout',
});

// 5xx 只允许固定安全文案；未知 code 回落 internal_error。
const SAFE_5XX_CODES = new Set(['internal_error', 'upstream_error', 'unavailable', 'timeout']);

const BUILTIN_ERRORS = Object.freeze({
  FST_ERR_CTP_BODY_TOO_LARGE: [413, 'payload_too_large'],
  FST_ERR_CTP_INVALID_MEDIA_TYPE: [415, 'unsupported_media_type'],
  FST_ERR_CTP_INVALID_JSON_BODY: [400, 'invalid_json'],
  FST_ERR_CTP_EMPTY_JSON_BODY: [400, 'invalid_json'],
  FST_ERR_CTP_INVALID_CONTENT_LENGTH: [400, 'invalid_json'],
  FST_ERR_BAD_URL: [400, 'invalid_query'],
  FST_ERR_MAX_PARAM_LENGTH: [414, 'uri_too_long'],
});
export function sanitizeText(value, max = 200) {
  return String(value ?? '')
    .replace(CONTROL_PATTERN, ' ')
    .trim()
    .slice(0, max);
}

export function createApiError(status, code, message, extra = {}) {
  return new HttpError(status, message, { code, ...extra });
}

function normalizeCode(code, status) {
  const text = typeof code === 'string' ? code : '';
  if (CODE_PATTERN.test(text)) return text;
  return DEFAULT_CODE_BY_STATUS[status] || 'internal_error';
}

function sanitizePath(value) {
  const text = sanitizeText(value, 128);
  return /^(?:body|query|params)(?:\.|$)/.test(text) ? text : 'body';
}

function sanitizeFieldErrors(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 20).map((item) => ({
    path: sanitizePath(item?.path),
    message: sanitizeText(item?.message, 200) || '字段校验未通过',
  }));
}

function validationContext(error) {
  const raw = error?.validationContext;
  if (raw === 'querystring') return 'query';
  if (raw === 'body' || raw === 'params') return raw;
  return 'body';
}

function decodePointer(segment) {
  return String(segment).replaceAll('~1', '/').replaceAll('~0', '~');
}

function validationPath(entry, context) {
  const parts = String(entry?.instancePath || '')
    .split('/')
    .filter(Boolean)
    .map(decodePointer);
  if (entry?.keyword === 'required' && entry.params?.missingProperty) {
    parts.push(String(entry.params.missingProperty));
  }
  if (entry?.keyword === 'additionalProperties' && entry.params?.additionalProperty) {
    parts.push(String(entry.params.additionalProperty));
  }
  return parts.length ? `${context}.${parts.join('.')}` : context;
}

function validationMessage(entry) {
  switch (entry?.keyword) {
    case 'required':
      return '缺少必填字段';
    case 'additionalProperties':
      return '不支持的字段';
    case 'type':
      return '类型不正确';
    case 'minLength':
    case 'maxLength':
    case 'pattern':
    case 'format':
    case 'minimum':
    case 'maximum':
      return '格式不正确';
    default:
      return '字段校验未通过';
  }
}

function validationFieldErrors(error) {
  return error.validation.map((entry) => {
    const context = validationContext(error);
    return {
      path: validationPath(entry, context),
      message: validationMessage(entry),
    };
  });
}

function logInternalError(sink, error, request) {
  const record = {
    name: sanitizeText(error?.name || 'Error', 64) || 'Error',
    code: sanitizeText(error?.code || '', 64),
    requestId: sanitizeText(request?.id || '', 128),
  };
  try {
    if (typeof sink === 'function') sink(record);
    else moduleLogger(LOG_MODULE).error('未处理的错误', record);
  } catch {
    // 日志失败不影响错误响应；不再递归记录。
  }
}

function normalizeError(error) {
  if (Array.isArray(error?.validation) && error.validation.length > 0) {
    return {
      status: 422,
      code: 'validation_failed',
      message: ERROR_MESSAGES.validation_failed,
      fieldErrors: validationFieldErrors(error),
    };
  }
  if (error instanceof HttpError) {
    const status =
      Number.isInteger(error.status) && error.status >= 400 && error.status <= 599
        ? error.status
        : 500;
    const code = normalizeCode(error.extra?.code, status);
    const safe5xx = SAFE_5XX_CODES.has(code) ? code : 'internal_error';
    return {
      status,
      code: status >= 500 ? safe5xx : code,
      message:
        status >= 500
          ? ERROR_MESSAGES[safe5xx] || ERROR_MESSAGES.internal_error
          : sanitizeText(error.message, 200),
      fieldErrors: sanitizeFieldErrors(error.extra?.fieldErrors),
      details: error.extra?.details,
      // 429 统一通过 Retry-After 头给整数秒；domain 429 可用 retryAfterSeconds。
      retryAfter:
        status === 429 ? (error.extra?.retryAfter ?? error.extra?.retryAfterSeconds) : undefined,
      log: status >= 500,
    };
  }
  const builtin = BUILTIN_ERRORS[error?.code];
  if (builtin) {
    return {
      status: builtin[0],
      code: builtin[1],
      message: ERROR_MESSAGES[builtin[1]],
      fieldErrors: [],
      log: builtin[0] >= 500,
    };
  }
  const rawStatus = Number(error?.statusCode);
  if (Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus < 500) {
    const code = DEFAULT_CODE_BY_STATUS[rawStatus] || 'conflict';
    return { status: rawStatus, code, message: ERROR_MESSAGES[code], fieldErrors: [] };
  }
  return {
    status: 500,
    code: 'internal_error',
    message: ERROR_MESSAGES.internal_error,
    fieldErrors: [],
    log: true,
  };
}

function normalizeDetails(code, details) {
  if (code === 'unknown_query_parameter') {
    const parameter = sanitizeText(details?.parameter, 128);
    return parameter ? { parameter } : null;
  }
  if (code === 'invalid_expression') {
    const index = Number(details?.index);
    const length = Number(details?.length);
    return {
      index: Number.isFinite(index) && index >= 0 ? Math.min(Math.floor(index), 1_000_000_000) : 0,
      length:
        Number.isFinite(length) && length >= 1 ? Math.min(Math.floor(length), 1_000_000_000) : 1,
    };
  }
  return null;
}

function normalizeRetryAfter(value) {
  const seconds = Math.ceil(Number(value));
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 60;
}

/** 统一错误输出；frameworkErrors 也走这里（内部会补 requestId 与安全头）。 */
export function sendApiError(reply, request, options = {}) {
  if (reply.sent) return reply;
  const status = Number.isInteger(options.status) ? options.status : 500;
  const code = normalizeCode(options.code, status);
  const message =
    sanitizeText(options.message, 200) || ERROR_MESSAGES[code] || ERROR_MESSAGES.internal_error;
  const body = {
    error: {
      code,
      message,
      fieldErrors: sanitizeFieldErrors(options.fieldErrors),
      requestId: sanitizeText(request?.id ?? '', 128),
    },
  };
  const details = normalizeDetails(code, options.details);
  if (details) body.error.details = details;
  applyRequestIdHeader(reply, request);
  applySecurityHeaders(reply, request?.raw);
  reply.code(status).header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  if (options.allow) reply.header('Allow', options.allow);
  if (status === 429) reply.header('Retry-After', String(normalizeRetryAfter(options.retryAfter)));
  return reply.send(body);
}

export function rawPathname(rawUrl) {
  const text = String(rawUrl ?? '');
  const index = text.indexOf('?');
  return index < 0 ? text : text.slice(0, index);
}

/** 只解码一次；非法百分号编码返回 null。 */
export function decodePathname(rawUrl) {
  const raw = rawPathname(rawUrl);
  if (!raw.startsWith('/')) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export function isApiPath(pathname) {
  return API_ROUTE_PATTERN.test(String(pathname || ''));
}

/**
 * 匹配显式 API 路由模板（`/:param` 段）。返回 { overlong }：
 * overlong 表示路径段超过 maxParamLength——静态 wildcard 会先兜住超长参数，
 * 使 find-my-way 的 onMaxParamLength 不可达，这里按同一语义补发 414。
 */
function matchRoute(routeUrl, pathname, maxParamLength) {
  const routeSegments = String(routeUrl).split('/');
  const pathSegments = String(pathname).split('/');
  if (routeSegments.length !== pathSegments.length) return null;
  let overlong = false;
  for (let index = 0; index < routeSegments.length; index += 1) {
    const routeSegment = routeSegments[index];
    const value = pathSegments[index];
    if (routeSegment === '*') return { overlong };
    if (routeSegment.startsWith(':')) {
      if (!value) return null;
      if (value.length > maxParamLength) overlong = true;
    } else if (routeSegment !== value) {
      return null;
    }
  }
  return { overlong };
}

/** 405/414 共用：只匹配显式 API 路由（静态 wildcard/挂载根不在白名单内）。 */
export function matchApiRoute(routeManifest, pathname, maxParamLength = MAX_PARAM_LENGTH) {
  const methods = new Set();
  let overlong = false;
  for (const route of routeManifest || []) {
    if (!API_ROUTE_PATTERN.test(route.url)) continue;
    const match = matchRoute(route.url, pathname, maxParamLength);
    if (!match) continue;
    if (match.overlong) overlong = true;
    for (const method of route.methods || []) methods.add(String(method).toUpperCase());
  }
  return { methods: [...methods].sort(), overlong };
}

function sendTextNotFound(reply) {
  return reply
    .code(404)
    .header('Cache-Control', 'no-store')
    .type('text/plain; charset=utf-8')
    .send('Not Found');
}

/** Fastify frameworkErrors 回调：不执行 onRequest/onSend，必须手动补齐安全出口。 */
export function createFrameworkErrors({ internalErrorSink } = {}) {
  return function frameworkErrors(error, request, reply) {
    let status = 400;
    let code = 'invalid_query';
    if (error?.code === 'FST_ERR_MAX_PARAM_LENGTH') {
      status = 414;
      code = 'uri_too_long';
    } else if (error?.code !== 'FST_ERR_BAD_URL') {
      status = 500;
      code = 'internal_error';
      logInternalError(internalErrorSink, error, request);
    }
    try {
      sendApiError(reply, request, { status, code });
    } catch {
      // 错误出口自身失败时也不能回显 path 或堆栈。
      try {
        reply.raw.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
        reply.raw.end('Internal Server Error');
      } catch {
        // 连接已不可写，忽略。
      }
    }
  };
}

export function registerErrorHandling(app, { internalErrorSink, routeManifest } = {}) {
  app.setErrorHandler((error, request, reply) => {
    if (reply.sent) return;
    const normalized = normalizeError(error);
    if (normalized.log) logInternalError(internalErrorSink, error, request);
    sendApiError(reply, request, normalized);
  });

  app.setNotFoundHandler((request, reply) => {
    const pathname = decodePathname(request.raw?.url);
    if (pathname === null || !isApiPath(pathname)) return sendTextNotFound(reply);
    const { methods, overlong } = matchApiRoute(routeManifest, pathname);
    if (overlong) {
      return sendApiError(reply, request, { status: 414, code: 'uri_too_long' });
    }
    // 405 的 Allow 不应包含本次请求方法（GET 命中 GET-only 模板时是 404，不是 405）。
    const requestMethod = String(request.method || '').toUpperCase();
    const allow = methods.filter((method) => method !== requestMethod);
    if (allow.length > 0) {
      return sendApiError(reply, request, {
        status: 405,
        code: 'method_not_allowed',
        allow: allow.join(', '),
      });
    }
    return sendApiError(reply, request, { status: 404, code: 'not_found' });
  });
}
