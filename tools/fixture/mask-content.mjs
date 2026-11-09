// TVBox 规则内容的共享脱敏：resources.content 与两张 tvbox_cache 复用。
import { sha1Hex } from './crypto.mjs';
import { sanitizeJsonText } from './json-sanitize.mjs';

export const TVBOX_FALLBACK = '{"sites":[],"lives":[],"urls":[]}';

export function sanitizeTvboxJson(raw, seed, ctx) {
  return sanitizeJsonText(raw, seed, ctx, TVBOX_FALLBACK);
}

/** 缓存签名按脱敏后的内容重算；保留 40 hex 形状。 */
export function tvboxSignature(sanitizedContent) {
  return sha1Hex(`fixture-tvbox-cache:${sanitizedContent}`);
}
