// subscription_checks.content_type 来自远端响应头，是自由文本而非产品枚举。
// 只保留合法 MIME 媒体类型与常见安全 charset 参数，其余参数/自由文本一律丢弃；
// 非法或超长值退化为固定兜底 MIME，保证列始终是可解析的 content-type 形状。
export const FALLBACK_CONTENT_TYPE = 'application/octet-stream';
export const MAX_CONTENT_TYPE_INPUT = 256;

const MIME_TOKEN_RE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/;
const SAFE_MIME_CHARSETS = new Set([
  'utf-8',
  'utf8',
  'us-ascii',
  'ascii',
  'iso-8859-1',
  'latin1',
  'gb2312',
  'gbk',
  'big5',
  'utf-16',
  'utf-16le',
  'utf-16be',
]);

export function normalizeContentType(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.length > MAX_CONTENT_TYPE_INPUT) return FALLBACK_CONTENT_TYPE;
  const parts = raw.split(';');
  const media = parts[0].trim().toLowerCase();
  if (!MIME_TOKEN_RE.test(media)) return FALLBACK_CONTENT_TYPE;
  let charset = '';
  for (const part of parts.slice(1)) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim().toLowerCase();
    if (name !== 'charset') continue;
    const charsetValue = part
      .slice(separator + 1)
      .trim()
      .replace(/^"|"$/g, '')
      .toLowerCase();
    if (!SAFE_MIME_CHARSETS.has(charsetValue)) continue;
    charset = charsetValue;
    break;
  }
  return charset ? `${media}; charset=${charset}` : media;
}

/** 归一化前后完全相同：该值本就会被脱敏原样保留，不应当作源敏感整值 token。 */
export function isCanonicalContentType(value) {
  const raw = String(value ?? '').trim();
  return Boolean(raw) && normalizeContentType(raw) === raw;
}
