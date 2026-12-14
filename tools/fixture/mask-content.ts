// TVBox 规则内容的共享脱敏：resources.content 与两张 tvbox_cache 复用。
import { sha1Hex } from './crypto.ts';
import type { SanitizerContext } from './json-sanitize.ts';
import { sanitizeJsonText } from './json-sanitize.ts';

export const TVBOX_FALLBACK = '{"sites":[],"lives":[],"urls":[]}';

export function sanitizeTvboxJson(
  raw: unknown,
  seed: string,
  ctx: SanitizerContext,
): { value: string; parsed: boolean } {
  return sanitizeJsonText(raw, seed, ctx, TVBOX_FALLBACK);
}

/** 缓存签名按脱敏后的内容重算；保留 40 hex 形状。 */
export function tvboxSignature(sanitizedContent: unknown): string {
  return sha1Hex(`fixture-tvbox-cache:${sanitizedContent}`);
}
