// subscription_checks.content_type 来自远端响应头，是自由文本而非产品枚举。
// R7：媒体类型改为精确公开白名单（含本产品订阅输出格式），不再只做语法校验；
// 语法合法但未列入白名单的 MIME（如 `Alice/PrivateName`、`application/x-secretword`、
// 厂商点号子类型）一律退化为固定兜底 MIME。只保留白名单内的安全 charset 参数。
export const FALLBACK_CONTENT_TYPE = 'application/octet-stream';
export const MAX_CONTENT_TYPE_INPUT = 256;

export const PUBLIC_MIME_TYPES = new Set([
  'text/plain',
  'text/html',
  'text/yaml',
  'text/xml',
  'application/json',
  'application/xml',
  'application/yaml',
  'application/x-yaml',
  'application/octet-stream',
]);

const MIME_TOKEN_RE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/;
export const SAFE_MIME_CHARSETS = new Set([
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

export function normalizeContentType(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw || raw.length > MAX_CONTENT_TYPE_INPUT) return FALLBACK_CONTENT_TYPE;
  const parts = raw.split(';');
  const media = parts[0].trim().toLowerCase();
  if (!MIME_TOKEN_RE.test(media) || !PUBLIC_MIME_TYPES.has(media)) {
    return FALLBACK_CONTENT_TYPE;
  }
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
export function isCanonicalContentType(value: unknown): boolean {
  const raw = String(value ?? '').trim();
  return Boolean(raw) && normalizeContentType(raw) === raw;
}
