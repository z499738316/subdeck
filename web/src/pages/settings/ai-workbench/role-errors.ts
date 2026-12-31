/**
 * 角色管理错误解析（Phase 4 批 5）：统一读取 ApiError / 类错误对象的 status、code、
 * message 与 fieldErrors，供角色面板、弹窗与能力弹窗复用（不依赖具体错误类实例）。
 */
export interface ApiErrorInfo {
  status?: number;
  code?: string;
  message?: string;
  fieldErrors?: Array<{ path: string; message: string }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** 读取错误对象上的契约字段（缺失项保持 undefined）。 */
export function apiErrorInfo(error: unknown): ApiErrorInfo {
  if (!isRecord(error)) return {};
  const rawFields = Array.isArray(error.fieldErrors) ? error.fieldErrors : [];
  const fieldErrors = rawFields
    .filter(isRecord)
    .map((item) => ({ path: String(item.path ?? ''), message: String(item.message ?? '') }))
    .filter((item) => item.path !== '' || item.message !== '');
  return {
    status: typeof error.status === 'number' ? error.status : undefined,
    code: typeof error.code === 'string' ? error.code : undefined,
    message: typeof error.message === 'string' ? error.message : undefined,
    fieldErrors: fieldErrors.length > 0 ? fieldErrors : undefined,
  };
}
