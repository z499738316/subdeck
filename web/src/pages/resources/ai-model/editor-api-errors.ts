import { ApiError, errorMessage } from '@/lib/errors';

export function serverFieldIssues(error: unknown): { field: string; message: string }[] {
  if (!(error instanceof ApiError) || !error.data || typeof error.data !== 'object') return [];
  const errorBody = (error.data as Record<string, unknown>).error;
  if (!errorBody || typeof errorBody !== 'object') return [];
  const body = errorBody as Record<string, unknown>;
  const issues: { field: string; message: string }[] = [];
  if (Array.isArray(body.errorDetails)) {
    for (const item of body.errorDetails) {
      if (!item || typeof item !== 'object') continue;
      const detail = item as Record<string, unknown>;
      if (typeof detail.field === 'string' && typeof detail.message === 'string') {
        issues.push({ field: detail.field, message: detail.message });
      }
    }
  }
  if (!issues.length && typeof body.field === 'string' && typeof error.message === 'string') {
    issues.push({ field: body.field, message: error.message });
  }
  return issues;
}

export function describeTestError(error: unknown): string {
  const message = errorMessage(error);
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 401 || status === 403) return `${message}。鉴权失败，请检查 API Key 与鉴权方式。`;
  if (status === 429) return `${message}。上游限流（429），请稍后重试或检查配额。`;
  if (status >= 500) return `${message}。上游返回 5xx，请检查接口地址与服务状态。`;
  if (status === 0)
    return `${message}。网络不可达；若目标是内网地址，请开启「允许访问本机与局域网」。`;
  return message;
}
