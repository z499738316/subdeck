import { ApiError, errorMessage } from '@/lib/errors';

/** AI UI 统一术语：后端 API Key 文案映射为「默认密钥」。 */
export function localizeAiTerm(message: string): string {
  return message.replaceAll('API Key', '默认密钥');
}

/** 契约字段路径 → 表单路径：去掉 `body.`/`ai.` 前缀，`models[0]` → `models.0`。 */
export function normalizeServerFieldPath(path: string): string {
  return path
    .trim()
    .replace(/^body\./, '')
    .replace(/^ai\./, '')
    .replace(/\[(\d+)\]/g, '.$1');
}

export function fieldIssuesOf(error: unknown): { field: string; message: string }[] {
  if (!(error instanceof ApiError)) return [];
  return error.fieldErrors.map((item) => ({
    field: normalizeServerFieldPath(item.path),
    message: localizeAiTerm(item.message),
  }));
}

export function describeTestError(error: unknown): string {
  const message = errorMessage(error);
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 401 || status === 403) return `${message}。鉴权失败，请检查默认密钥与鉴权方式。`;
  if (status === 429) return `${message}。上游限流（429），请稍后重试或检查配额。`;
  if (status >= 500) return `${message}。上游返回 5xx，请检查接口地址与服务状态。`;
  if (status === 0) return `${message}。网络不可达；请检查接口地址、上游可达性与网络策略。`;
  return message;
}
