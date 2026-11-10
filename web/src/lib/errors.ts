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

export class ApiError extends Error {
  readonly status: number;
  readonly data: unknown;
  readonly retryAfterSeconds: number;
  readonly fieldErrors: { field: string; message: string }[];
  readonly errors: string[];

  constructor(message: string, status = 0, data: unknown = null, retryAfterSeconds = 0) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
    this.retryAfterSeconds = retryAfterSeconds;
    this.fieldErrors = extractFieldErrors(data);
    this.errors = extractErrors(data);
  }

  get kind(): ApiErrorKind {
    if (this.status === 0) return 'network';
    if (this.status === 401) return 'auth';
    if (this.status === 403) return 'forbidden';
    if (this.status === 404) return 'notFound';
    if (this.status === 409) return 'conflict';
    if (this.status === 422 || this.status === 400) return 'validation';
    if (this.status === 429) return 'rateLimit';
    if (this.status >= 500) return 'server';
    return 'unknown';
  }

  get retryable(): boolean {
    return this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function extractFieldErrors(data: unknown): { field: string; message: string }[] {
  if (!isRecord(data) || !isRecord(data.error)) return [];
  const raw = data.error.fieldErrors;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is Record<string, unknown> => isRecord(item) && typeof item.field === 'string',
    )
    .map((item) => ({ field: String(item.field), message: String(item.message ?? '') }));
}

function extractErrors(data: unknown): string[] {
  if (!isRecord(data) || !isRecord(data.error)) return [];
  const raw = data.error.errors;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => String(item))
    .filter(Boolean)
    .slice(0, 12);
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
