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
import { applyRequestIdHeader } from './request-id.js';
import { applyPluginApiCors, applySecurityHeaders } from './security.js';
import { AI_WORKBENCH_ERROR_MESSAGES, normalizeDetails } from './error-details.js';
import { sanitizeText } from './text.js';
import { decodePathname, isApiPath, isExternalPath, matchApiRoute } from './route-path.js';
import { externalFrameworkKind, sendExternalFrameworkError } from './external-framework.js';
import type { StatusPageLimitPort } from './external-framework.js';
import { logInternalError } from './routes/b4-external-helpers.js';
import {
  handlePluginHttpFallback,
  type PluginHttpFallbackService,
} from './routes/plugin-host-surface-routes.js';
export { logInternalError, sanitizeText };
export {
  MAX_PARAM_LENGTH,
  decodePathname,
  isApiPath,
  isExternalPath,
  matchApiRoute,
  rawPathname,
} from './route-path.js';

// infra/errors.js 仍为 JS（批次 7f 迁移）：以类型增强声明 HttpError.extra 的可读字段，
// 运行期形状/构造器不变，只为错误出口提供本地 seam。
declare module '../../infra/errors.js' {
  interface HttpError {
    extra?: {
      code?: unknown;
      fieldErrors?: unknown;
      details?: Record<string, unknown>;
      retryAfter?: unknown;
      retryAfterSeconds?: unknown;
    } | null;
  }
}

const CODE_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;

export const ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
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
  ...AI_WORKBENCH_ERROR_MESSAGES,
  rate_limited: '尝试次数过多，请稍后再试',
  agent_budget_exceeded: '该角色的预算用尽，可调整预算后再试',
  internal_error: '服务器内部错误',
  upstream_error: '上游服务错误',
  unavailable: '服务不可用',
  timeout: '上游服务超时',
  vm_unavailable: '长期历史暂不可用',
  two_factor_unavailable: '两步验证暂不可用，请恢复 secret.key',
  not_ready: '插件尚未就绪',
  download_failed: '下载失败',
  start_timeout: '启动超时',
  health_failed: '健康检查失败',
  crash: '进程异常退出',
  memory_limit: '内存超限',
  data_migration_failed: '数据迁移失败',
  snapshot_failed: '数据快照失败',
  internal: '服务暂时不可用',
});
export const DEFAULT_CODE_BY_STATUS: Readonly<Record<number, string>> = Object.freeze({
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
const SAFE_5XX_CODES = new Set([
  'internal_error',
  'upstream_error',
  'unavailable',
  'timeout',
  'vm_unavailable',
  'two_factor_unavailable',
  'not_ready',
  'download_failed',
  'start_timeout',
  'health_failed',
  'crash',
  'memory_limit',
  'data_migration_failed',
  'snapshot_failed',
  'internal',
]);
// 允许 503 unavailable 使用少量预定义固定文案（非用户输入、无敏感信息），
// 其余 5xx 仍强制按 code 固定文案。
const SAFE_5XX_FIXED_TEXTS = new Set(['订阅引擎不可达，修改未保存', '订阅引擎不可用或订阅不存在']);

const BUILTIN_ERRORS: Readonly<Record<string, [number, string]>> = Object.freeze({
  FST_ERR_CTP_BODY_TOO_LARGE: [413, 'payload_too_large'],
  FST_ERR_CTP_INVALID_MEDIA_TYPE: [415, 'unsupported_media_type'],
  FST_ERR_CTP_INVALID_JSON_BODY: [400, 'invalid_json'],
  FST_ERR_CTP_EMPTY_JSON_BODY: [400, 'invalid_json'],
  FST_ERR_CTP_INVALID_CONTENT_LENGTH: [400, 'invalid_json'],
  FST_ERR_BAD_URL: [400, 'invalid_query'],
  FST_ERR_MAX_PARAM_LENGTH: [414, 'uri_too_long'],
});

/** 原始请求 seam：错误出口只读取 URL/headers/socket。 */
interface RawRequestLike {
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { encrypted?: unknown; remoteAddress?: string; [key: symbol]: unknown };
  connection?: { remoteAddress?: string };
}

/** Fastify 请求 seam。 */
interface ErrorRequest {
  id?: unknown;
  method?: unknown;
  raw: RawRequestLike;
  routeOptions?: { url?: unknown; config?: Record<string, unknown> | null } | null;
}

/** Fastify reply seam（错误出口最小面：错误体/头的写入与 sent 判定）。 */
interface SendErrorReply {
  sent?: unknown;
  code(status: number): SendErrorReply;
  header(name: string, value: string): SendErrorReply;
  type(value: string): SendErrorReply;
  send(payload?: unknown): unknown;
}

/** Fastify reply seam（错误出口含 raw 兜底写响应）。 */
interface ErrorReply extends SendErrorReply {
  code(status: number): ErrorReply;
  header(name: string, value: string): ErrorReply;
  type(value: string): ErrorReply;
  hijack(): unknown;
  raw: {
    headersSent?: boolean;
    destroy(): unknown;
    writeHead(status: number, headers: Record<string, unknown>): unknown;
    end(payload?: unknown): unknown;
  };
}

/** 错误对象 seam：Fastify/AJV/HttpError 的并集字段。 */
interface ErrorLike {
  validation?: ValidationEntry[] | null;
  validationContext?: unknown;
  status?: number;
  statusCode?: unknown;
  code?: string;
  message?: unknown;
  name?: unknown;
  retryAfter?: unknown;
  extra?: {
    code?: unknown;
    fieldErrors?: unknown;
    details?: Record<string, unknown>;
    retryAfter?: unknown;
    retryAfterSeconds?: unknown;
  } | null;
}

interface ValidationEntry {
  instancePath?: unknown;
  keyword?: unknown;
  params?: { missingProperty?: unknown; additionalProperty?: unknown } | null;
}

interface FieldError {
  path: string;
  message: string;
}

interface NormalizedError {
  status: number;
  code: string;
  message: string;
  fieldErrors: FieldError[];
  details?: Record<string, unknown>;
  retryAfter?: unknown;
  log?: boolean;
}

/** 路由清单条目 seam（onRoute 采集）；405/414 只读取 url/methods。 */
interface RouteManifestEntry {
  url?: string;
  methods?: unknown[] | null;
}

/** sendApiError 选项 seam。 */
interface SendApiErrorOptions {
  status?: number;
  code?: unknown;
  message?: unknown;
  fieldErrors?: unknown;
  details?: Record<string, unknown>;
  allow?: string;
  retryAfter?: unknown;
}

/** registerErrorHandling 选项 seam。 */
interface ErrorHandlingOptions {
  internalErrorSink?: unknown;
  routeManifest?: RouteManifestEntry[] | null;
  mcpFallback?: ((request: ErrorRequest, reply: ErrorReply) => Promise<unknown>) | null;
  pluginHost?: PluginHttpFallbackService | null;
}

/** Fastify 实例 seam：只使用错误处理器与 404 处理器注册。 */
interface ErrorApp {
  setErrorHandler(
    handler: (error: ErrorLike, request: ErrorRequest, reply: ErrorReply) => unknown,
  ): unknown;
  setNotFoundHandler(
    handler: (request: ErrorRequest, reply: ErrorReply) => Promise<unknown>,
  ): unknown;
}

export function createApiError(
  status: number,
  code: string,
  message?: unknown,
  extra?: Record<string, unknown>,
): HttpError;
export function createApiError(
  status: number,
  code: string,
  message?: unknown,
  extra: Record<string, unknown> = {},
) {
  // 边界：既有重载对外声明 message?: unknown；HttpError 按 @fastify/error format 处理原值。
  return new HttpError(status, message as string, { code, ...extra });
}

function normalizeCode(code: unknown, status: number) {
  const text = typeof code === 'string' ? code : '';
  if (CODE_PATTERN.test(text)) return text;
  return DEFAULT_CODE_BY_STATUS[status] || 'internal_error';
}

function sanitizePath(value: unknown) {
  const text = sanitizeText(value, 128);
  if (/^(?:body|query|params)(?:\.|$)/.test(text)) return text;
  if (/^manifest(?:\.[A-Za-z0-9_-]+)*$/.test(text)) return text;
  return 'body';
}

function sanitizeFieldErrors(list: unknown): FieldError[] {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 20).map((item) => ({
    path: sanitizePath(item?.path),
    message: sanitizeText(item?.message, 200) || '字段校验未通过',
  }));
}

function validationContext(error: ErrorLike) {
  const raw = error?.validationContext;
  if (raw === 'querystring') return 'query';
  if (raw === 'body' || raw === 'params') return raw;
  return 'body';
}

function decodePointer(segment: unknown) {
  return String(segment).replaceAll('~1', '/').replaceAll('~0', '~');
}

function validationPath(entry: ValidationEntry, context: string) {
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

function validationMessage(entry: ValidationEntry) {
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

function validationFieldErrors(validation: ValidationEntry[], error: ErrorLike) {
  return validation.map((entry) => {
    const context = validationContext(error);
    return {
      path: validationPath(entry, context),
      message: validationMessage(entry),
    };
  });
}

function logErrorSafely(sink: unknown, error: ErrorLike, request: ErrorRequest) {
  try {
    logInternalError(sink, error, request);
  } catch {
    // 日志失败不影响错误响应；不再递归记录。
  }
}

function httpErrorMessage(error: ErrorLike, status: number, code: string): string {
  if (status < 500) return sanitizeText(error.message, 200);
  if (
    status === 503 &&
    code === 'unavailable' &&
    typeof error.message === 'string' &&
    SAFE_5XX_FIXED_TEXTS.has(error.message)
  ) {
    return error.message;
  }
  return ERROR_MESSAGES[code] || ERROR_MESSAGES.internal_error;
}

function normalizeError(error: ErrorLike): NormalizedError {
  if (Array.isArray(error?.validation) && error.validation.length > 0) {
    return {
      status: 422,
      code: 'validation_failed',
      message: ERROR_MESSAGES.validation_failed,
      fieldErrors: validationFieldErrors(error.validation, error),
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
      message: httpErrorMessage(error, status, safe5xx),
      fieldErrors: sanitizeFieldErrors(error.extra?.fieldErrors),
      details: error.extra?.details,
      // 429 统一通过 Retry-After 头给整数秒；domain 429 可用 retryAfterSeconds。
      retryAfter:
        status === 429 ? (error.extra?.retryAfter ?? error.extra?.retryAfterSeconds) : undefined,
      log: status >= 500,
    };
  }
  const builtin = error.code === undefined ? undefined : BUILTIN_ERRORS[error.code];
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

function normalizeRetryAfter(value: unknown) {
  const seconds = Math.ceil(Number(value));
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 60;
}

/** 错误体固定形状：details 只在白名单 code 下出现。 */
interface ErrorBody {
  error: {
    code: string;
    message: string;
    fieldErrors: FieldError[];
    requestId: string;
    details?: Record<string, unknown>;
  };
}

/** 统一错误输出；frameworkErrors 也走这里（内部会补 requestId 与安全头）。 */
export function sendApiError(
  reply: SendErrorReply,
  request: ErrorRequest,
  options: SendApiErrorOptions = {},
) {
  if (reply.sent) return reply;
  const status =
    typeof options.status === 'number' && Number.isInteger(options.status) ? options.status : 500;
  const code = normalizeCode(options.code, status);
  const message =
    sanitizeText(options.message, 200) || ERROR_MESSAGES[code] || ERROR_MESSAGES.internal_error;
  const body: ErrorBody = {
    error: {
      code,
      message,
      fieldErrors: sanitizeFieldErrors(options.fieldErrors),
      requestId: sanitizeText(request?.id ?? '', 128),
    },
  };
  const details = normalizeDetails(code, options.details ?? {});
  if (details) body.error.details = details;
  applyRequestIdHeader(reply, request);
  applySecurityHeaders(reply, request?.raw);
  const rawUrl = String(request?.raw?.url || '').split('?')[0];
  if (rawUrl.startsWith('/plugin-api/')) applyPluginApiCors(reply, request?.raw);
  reply.code(status).header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  if (options.allow) reply.header('Allow', options.allow);
  if (status === 429) reply.header('Retry-After', String(normalizeRetryAfter(options.retryAfter)));
  return reply.send(body);
}

function sendTextNotFound(reply: ErrorReply) {
  return reply
    .code(404)
    .header('Cache-Control', 'no-store')
    .header('X-Frame-Options', 'DENY')
    .header('X-Content-Type-Options', 'nosniff')
    .type('text/plain; charset=utf-8')
    .send('Not Found');
}

/** Fastify frameworkErrors 回调：不执行 onRequest/onSend，必须手动补齐安全出口。 */
interface FrameworkErrorOptions {
  internalErrorSink?: unknown;
  getStatusPageLimit?: () => StatusPageLimitPort | null;
  getPluginHost?: () => PluginHttpFallbackService | null | undefined;
}
export function createFrameworkErrors(options: FrameworkErrorOptions = {}) {
  const { internalErrorSink, getStatusPageLimit, getPluginHost } = options;
  return function frameworkErrors(error: ErrorLike, request: ErrorRequest, reply: ErrorReply) {
    if (handlePluginHttpFallback(request, reply, true, getPluginHost?.())) return;
    const externalKind = externalFrameworkKind(request?.raw?.url);
    if (externalKind) {
      try {
        reply.hijack();
        const statusPageLimit =
          externalKind === 'status-page' ? (getStatusPageLimit?.() ?? null) : null;
        sendExternalFrameworkError(externalKind, request, reply, { statusPageLimit });
      } catch {
        try {
          reply.raw.destroy();
        } catch {
          /* 连接已不可写，忽略。 */
        }
      }
      return;
    }
    let status = 400;
    let code = 'invalid_query';
    if (error?.code === 'FST_ERR_MAX_PARAM_LENGTH') {
      status = 414;
      code = 'uri_too_long';
    } else if (error?.code !== 'FST_ERR_BAD_URL') {
      status = 500;
      code = 'internal_error';
      logErrorSafely(internalErrorSink, error, request);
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

interface NotFoundOptions {
  routeManifest: RouteManifestEntry[] | null | undefined;
  pluginHost?: PluginHttpFallbackService | null;
}
function handleApiNotFound(request: ErrorRequest, reply: ErrorReply, options: NotFoundOptions) {
  const { routeManifest, pluginHost } = options;
  if (handlePluginHttpFallback(request, reply, false, pluginHost)) return;
  const pathname = decodePathname(request.raw?.url);
  // B6a：/health 所有非 GET/HEAD（含 TRACE/PROPFIND 等未注册方法）兜底 405 + Allow。
  if (pathname === '/health') {
    return reply
      .code(405)
      .header('Cache-Control', 'no-store')
      .header('Allow', 'GET, HEAD')
      .type('text/plain; charset=utf-8')
      .send('Method Not Allowed');
  }
  if (pathname === null || !isApiPath(pathname)) return sendTextNotFound(reply);
  // 外部路径逐条显式注册并自行输出协议原生 404；兜底也绝不用 3.0 JSON 体。
  if (isExternalPath(pathname)) return sendTextNotFound(reply);
  const { methods, overlong } = matchApiRoute(routeManifest, pathname);
  if (overlong) return sendApiError(reply, request, { status: 414, code: 'uri_too_long' });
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
}

export function registerErrorHandling(app: ErrorApp, options: ErrorHandlingOptions = {}) {
  const { internalErrorSink, routeManifest, mcpFallback = null, pluginHost = null } = options;
  app.setErrorHandler((error, request, reply) => {
    if (reply.sent) return;
    // 外部冻结面不被 3.0 错误体改写；路由应自行输出协议原生错误，这里只做兜底。
    if (request.routeOptions?.config?.external === true) {
      if (reply.raw?.headersSent) {
        logErrorSafely(internalErrorSink, error, request);
        try {
          reply.raw.destroy();
        } catch {
          /* 连接已断开 */
        }
        return;
      }
      // 限流插件在外部面抛出的 429 需要保留协议语义，不能降级成 500。
      if (Number(error?.statusCode) === 429) {
        const retryAfter = Math.max(1, Math.ceil(Number(error?.retryAfter) || 1));
        reply
          .code(429)
          .header('Cache-Control', 'no-store')
          .header('Retry-After', String(retryAfter))
          .type('text/plain; charset=utf-8');
        return reply.send('Too Many Requests');
      }
      logErrorSafely(internalErrorSink, error, request);
      reply.code(500).header('Cache-Control', 'no-store').type('text/plain; charset=utf-8');
      return reply.send('Internal Server Error');
    }
    const normalized = normalizeError(error);
    if (normalized.log) logErrorSafely(internalErrorSink, error, request);
    sendApiError(reply, request, normalized);
  });

  app.setNotFoundHandler(async (request, reply) => {
    if (mcpFallback && externalFrameworkKind(request.raw?.url) === 'mcp') {
      await mcpFallback(request, reply);
      return;
    }
    return handleApiNotFound(request, reply, { routeManifest, pluginHost });
  });
}
