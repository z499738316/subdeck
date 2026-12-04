/*
 * check-runs 不透明 ID（01 §3.2/§4.1）：
 * - 类型前缀 sub-/bs-/tv- 保证三类型全局唯一，解析先定类型；
 * - 只含 [A-Za-z0-9._-]，1–64；不落库、不含业务信息。
 */
import { secureToken } from './hash.js';

export const CHECK_RUN_TYPES = Object.freeze(['subscription', 'book-source', 'tvbox']);
export const CHECK_RUN_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
export const CHECK_RUN_ID_MAX = 64;

const PREFIX_BY_TYPE = Object.freeze({
  subscription: 'sub-',
  'book-source': 'bs-',
  tvbox: 'tv-',
});

export function newCheckRunId(type, now = Date.now()) {
  const prefix = PREFIX_BY_TYPE[type];
  if (!prefix) throw new Error('unknown check-run type');
  return `${prefix}${now.toString(36)}-${secureToken(6)}`;
}

/** 只按前缀判断类型；未知前缀返回 null，由调用方查库/404。 */
export function typeFromCheckRunId(id) {
  const text = String(id ?? '');
  if (!CHECK_RUN_ID_PATTERN.test(text)) return null;
  for (const [type, prefix] of Object.entries(PREFIX_BY_TYPE)) {
    if (text.startsWith(prefix)) return type;
  }
  return null;
}

export function isCheckRunId(id) {
  return CHECK_RUN_ID_PATTERN.test(String(id ?? ''));
}
