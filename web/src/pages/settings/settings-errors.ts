import { ApiError, fieldErrorMap } from '@/lib/errors';

/** 3.0 错误码直接来自 `ApiError.code`。 */
export function apiErrorCode(error: unknown): string {
  return error instanceof ApiError ? error.code : '';
}

/** 契约 `fieldErrors[{path,message}]` 的可读文案；旧 `errors[]` 已删除。 */
export function apiErrorMessages(error: unknown): string[] {
  if (!(error instanceof ApiError)) return [];
  return error.fieldErrors.map((item) => item.message || item.path).filter(Boolean);
}

/** 把 `fieldErrors[].path` 映射到表单字段；不存在的路径交给页面级提示。 */
export function applyApiFieldErrors(
  error: unknown,
  fields: Record<string, unknown>,
  setError: (path: string, message: string) => void,
): void {
  for (const [path, message] of Object.entries(fieldErrorMap(error))) {
    if (path in fields) setError(path, message);
  }
}
