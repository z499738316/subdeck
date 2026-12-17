/*
 * 资源编辑器保存/同步错误与 OPML 清空守卫（B 批 3/3 · R1/R19/R2）。
 * - 服务端 422 fieldErrors → 表单/内部标识/内容错误，其余消息合并展示；
 * - OPML 已有非空清单被清空时阻止保存并给出固定文案；
 * - 同步 422 优先字段消息，多条以「；」连接。
 */
import { ApiError, errorMessage } from '@/lib/errors';
import type { EditorFieldErrors } from './editor-schema';
import { parseOpmlContent } from './opml-content';

const BODY_FIELDS: Readonly<Record<string, keyof EditorFieldErrors>> = Object.freeze({
  name: 'name',
  description: 'description',
  sourceUrl: 'sourceUrl',
  sourceAutoUpdate: 'sourceAutoUpdate',
  sourceInterval: 'sourceIntervalMinutes',
  interval: 'interval',
  behavior: 'behavior',
  format: 'format',
  enabled: 'enabled',
  content: 'content',
  slug: 'slug',
});

export const SLUG_FALLBACK_ERROR = '内部标识创建后不可修改';
export const OPML_CLEAR_ERROR = '至少保留 1 个 Feed；现有清单不能清空。';

export function mapResourceSaveError(error: unknown): {
  fieldErrors: EditorFieldErrors;
  messages: string[];
} {
  const fieldErrors: EditorFieldErrors = {};
  const messages: string[] = [];
  const push = (message: string) => {
    if (message && !messages.includes(message)) messages.push(message);
  };
  if (error instanceof ApiError) {
    for (const item of error.fieldErrors) {
      const raw = String(item.path || '')
        .trim()
        .replace(/^body\./, '');
      const message =
        raw === 'slug'
          ? String(item.message || '').trim() || SLUG_FALLBACK_ERROR
          : String(item.message || '').trim();
      if (!message) continue;
      const key = BODY_FIELDS[raw];
      if (key) {
        if (!fieldErrors[key]) fieldErrors[key] = message;
        push(message);
      } else {
        push(message);
      }
    }
    if (!messages.length) push(error.message || errorMessage(error));
  } else {
    push(errorMessage(error));
  }
  return { fieldErrors, messages };
}

export function opmlClearBlockMessage(
  kind: string,
  originalContent: string | null | undefined,
  content: string | null | undefined,
): string | null {
  if (kind !== 'opml') return null;
  const original = parseOpmlContent(originalContent ?? '');
  if (!original.ok || original.doc.feeds.length === 0) return null;
  const current = parseOpmlContent(content ?? '');
  if (!current.ok || current.doc.feeds.length > 0) return null;
  return OPML_CLEAR_ERROR;
}

export function syncFailureMessage(error: unknown): string {
  if (error instanceof ApiError && error.fieldErrors.length) {
    const messages = error.fieldErrors
      .map((item) => String(item.message || '').trim())
      .filter(Boolean);
    if (messages.length) return messages.join('；');
  }
  return errorMessage(error);
}

export function resourceActionErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.fieldErrors.length) {
    const messages = error.fieldErrors
      .map((item) => String(item.message || '').trim())
      .filter(Boolean);
    if (messages.length) return messages.join('；');
  }
  return errorMessage(error);
}
