import type { FieldError } from './contracts/generated';

export type ApiErrorKind =
  | 'network'
  | 'timeout'
  | 'auth'
  | 'forbidden'
  | 'notFound'
  | 'conflict'
  | 'rateLimit'
  | 'validation'
  | 'server'
  | 'unknown';

export interface ApiErrorInit {
  message: string;
  status?: number;
  code?: string;
  data?: unknown;
  fieldErrors?: FieldError[];
  requestId?: string;
  details?: unknown;
  retryAfterSeconds?: number;
}

/**
 * 管理 API 的唯一错误类型（3.0 契约 `{error:{code,message,fieldErrors,requestId,details}}`）。
 * `retryAfterSeconds` 只来自 `Retry-After` 响应头，不再读取响应体顶层旧字段。
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly data: unknown;
  readonly fieldErrors: FieldError[];
  readonly requestId: string;
  readonly details: unknown;
  readonly retryAfterSeconds: number;

  constructor(init: ApiErrorInit) {
    super(init.message);
    this.name = 'ApiError';
    this.status = init.status ?? 0;
    this.code = init.code ?? '';
    this.data = init.data ?? null;
    this.fieldErrors = init.fieldErrors ?? [];
    this.requestId = init.requestId ?? '';
    this.details = init.details;
    this.retryAfterSeconds = init.retryAfterSeconds ?? 0;
  }

  get kind(): ApiErrorKind {
    if (this.code === 'timeout' || this.status === 408) return 'timeout';
    if (this.status === 0) return 'network';
    if (this.status === 401) return 'auth';
    if (this.status === 403) return 'forbidden';
    if (this.status === 404) return 'notFound';
    if (this.status === 409 || this.status === 412) return 'conflict';
    if (this.status === 422 || this.status === 400) return 'validation';
    if (this.status === 429) return 'rateLimit';
    if (this.status >= 500) return 'server';
    return 'unknown';
  }

  get retryable(): boolean {
    return this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500;
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message || '发生未知错误';
  return '发生未知错误';
}

export function errorTitle(error: unknown): string {
  if (!(error instanceof ApiError)) return '请求失败';
  switch (error.kind) {
    case 'network':
      return '网络连接失败';
    case 'timeout':
      return '请求超时';
    case 'auth':
      return '登录已失效';
    case 'forbidden':
      return '没有权限';
    case 'notFound':
      return '对象不存在';
    case 'conflict':
      return '数据冲突';
    case 'rateLimit':
      return '请求过于频繁';
    case 'validation':
      return '输入有误';
    case 'server':
      return '服务暂时不可用';
    default:
      return '请求失败';
  }
}

/** 把契约 `fieldErrors[{path,message}]` 收成 `{[path]: message}`，供表单/RHF 映射。 */
export function fieldErrorMap(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError)) return {};
  const result: Record<string, string> = {};
  for (const item of error.fieldErrors) {
    if (item.path && item.message) result[item.path] = item.message;
  }
  return result;
}
