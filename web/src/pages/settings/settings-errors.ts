import { ApiError } from '@/lib/errors';

function errorPayload(error: unknown): Record<string, unknown> | null {
  if (!(error instanceof ApiError)) return null;
  const data = error.data;
  if (!data || typeof data !== 'object') return null;
  const payload = (data as Record<string, unknown>).error;
  return payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
}

export function apiErrorCode(error: unknown): string {
  const code = errorPayload(error)?.code;
  return typeof code === 'string' ? code : '';
}

/** 后端 errors[] 可能是字符串或 {message}；只提取可读文案。 */
export function apiErrorMessages(error: unknown): string[] {
  const raw = errorPayload(error)?.errors;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (typeof item === 'string') return item;
      if (item && typeof item === 'object') {
        const message = (item as Record<string, unknown>).message;
        return typeof message === 'string' ? message : '';
      }
      return '';
    })
    .filter(Boolean);
}
