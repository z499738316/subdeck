/*
 * 会话历史搜索参数校验与 LIKE 转义（Phase 4 批 5，01 §4.4 / R-51 / R-52）：
 * - q 可选：去首尾空白后 1–100 码点；全空白 = 不过滤；
 * - 含不可见字符（isInvisibleCodePoint，覆盖 C0 / DEL / C1 / Cf / 双向等）→ 422 固定文案；
 * - LIKE 通配符 `%` `_` `\` 转义并参数化。
 */
import { isInvisibleCodePoint } from '../../../shared/version-redaction.js';

export const CONVERSATION_SEARCH_MESSAGES = Object.freeze({
  length: '搜索关键词长度需在 1–100 个字符之间',
  chars: '搜索关键词包含不支持的字符',
});

export type SearchQueryCheck = { ok: true; value: string | null } | { ok: false; message: string };

export function normalizeConversationSearch(raw: unknown): SearchQueryCheck {
  if (raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'string') {
    return { ok: false, message: CONVERSATION_SEARCH_MESSAGES.chars };
  }
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: true, value: null };
  const length = Array.from(trimmed).length;
  if (length < 1 || length > 100) {
    return { ok: false, message: CONVERSATION_SEARCH_MESSAGES.length };
  }
  for (const ch of trimmed) {
    if (isInvisibleCodePoint(ch.codePointAt(0) ?? 0)) {
      return { ok: false, message: CONVERSATION_SEARCH_MESSAGES.chars };
    }
  }
  return { ok: true, value: trimmed };
}

/** LIKE 转义（与知识检索同口径）：`\` `%` `_` 前加反斜杠。 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}
