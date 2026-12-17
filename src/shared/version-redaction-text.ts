/*
 * 版本快照共享脱敏基础（普通聚合与 MCP 版本共用）：
 * 常量、标记辅助、有限轮次 percent/JSON 转义解码、敏感键/参数判定与 URL 结构解析。
 * URL 扫描见 version-redaction-url-scan.ts；自由文本见 version-redaction-free.ts；
 * 结构化递归与失败关闭见 version-redaction.ts。
 */
export const VERSION_PLACEHOLDER = '••••';
export const REDACTION_MARKER = '⟦••••⟧';
export const VERSION_SNAPSHOT_MAX_BYTES = 1_048_576;
export const OMITTED_SNAPSHOT_KEY = '__subdeck_omitted__';
export const MAX_DECODE_ROUNDS = 4;
export const MAX_DECODE_VARIANTS = 16;

export interface ParsedUrl {
  prefix: string;
  authority: string;
  path: string;
  query: string | null;
  fragment: string | null;
}

export interface ParsedUrlToken {
  start: number;
  end: number;
  raw: string;
  parsed: ParsedUrl | null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 单轮 percent 解码：解码所有合法 %XX 串，非法序列保持原样（不因一个坏序列放弃整串）。 */
export function decodePercentOnce(value: string): string {
  if (!value.includes('%')) return value;
  return value.replace(/(?:%[0-9A-Fa-f]{2})+/g, (sequence) => {
    try {
      return decodeURIComponent(sequence);
    } catch {
      return sequence.replace(/%([0-9A-Fa-f]{2})/g, (_all, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      );
    }
  });
}

const JSON_ESCAPE_PATTERN = /\\(u[0-9A-Fa-f]{4}|["\\/bfnrt])/g;
const JSON_ESCAPE_SIMPLE: Record<string, string> = {
  '"': '"',
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
};

/** 单轮 JSON 字符串反转义（`\/`、`\uXXXX`、常见转义）；非法序列保持原样。 */
export function decodeJsonEscapesOnce(value: string): string {
  if (!value.includes('\\')) return value;
  return value.replace(JSON_ESCAPE_PATTERN, (match, token: string) => {
    if (token.startsWith('u')) return String.fromCharCode(Number.parseInt(token.slice(1), 16));
    return JSON_ESCAPE_SIMPLE[token] ?? match;
  });
}

/** 返回原始值与有限轮次（防 DoS）percent 解码后的全部变体。 */
export function percentDecodeVariants(value: string, maxRounds = MAX_DECODE_ROUNDS): string[] {
  const variants = [value];
  let current = value;
  for (let round = 0; round < maxRounds; round += 1) {
    if (!current.includes('%')) break;
    const next = decodePercentOnce(current);
    if (next === current) break;
    variants.push(next);
    current = next;
  }
  return variants;
}

function decodeCandidates(value: string): string[] {
  const out: string[] = [];
  if (value.includes('%')) out.push(decodePercentOnce(value));
  if (value.includes('\\')) out.push(decodeJsonEscapesOnce(value));
  return out;
}

/** 返回原值及有界轮次的 percent/JSON 转义解码变体（总变体数有上限，供检测与失败关闭复扫）。 */
export function decodeVariants(
  value: string,
  maxRounds = MAX_DECODE_ROUNDS,
  maxVariants = MAX_DECODE_VARIANTS,
): string[] {
  const variants = [value];
  const seen = new Set<string>([value]);
  let frontier = [value];
  for (let round = 0; round < maxRounds && frontier.length > 0; round += 1) {
    const next: string[] = [];
    for (const current of frontier) {
      for (const candidate of decodeCandidates(current)) {
        if (candidate === current || seen.has(candidate)) continue;
        if (variants.length >= maxVariants) return variants;
        seen.add(candidate);
        variants.push(candidate);
        next.push(candidate);
      }
    }
    frontier = next;
  }
  for (let pass = 0; pass < 2; pass += 1) {
    let added = false;
    for (const current of [...variants]) {
      for (const candidate of decodeCandidates(current)) {
        if (candidate === current || seen.has(candidate)) continue;
        if (variants.length >= maxVariants) return variants;
        seen.add(candidate);
        variants.push(candidate);
        added = true;
      }
    }
    if (!added) break;
  }
  return variants;
}

export function displayRedactionText(text: string): string {
  return text.split(REDACTION_MARKER).join(VERSION_PLACEHOLDER);
}

export function containsRedactionMarker(value: unknown): boolean {
  return typeof value === 'string' && value.includes(REDACTION_MARKER);
}

export function stripRedactionMarkers(text: string): string {
  return text.split(REDACTION_MARKER).join('');
}

/** 值是否只由内部标记/占位/空白/引号组成（判定已脱敏）。 */
export function isMaskedText(value: string): boolean {
  const stripped = value
    .split(REDACTION_MARKER)
    .join('')
    .split(VERSION_PLACEHOLDER)
    .join('')
    .replace(/[\s"'`\\]/g, '');
  return stripped.length === 0;
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const STRUCTURED_KEY_TOKENS = new Set([
  'token',
  'secret',
  'password',
  'passwd',
  'pwd',
  'passphrase',
  'cookie',
  'authorization',
  'credential',
  'credentials',
  'signature',
  'sig',
  'auth',
  'bearer',
  'userinfo',
  'header',
  'headers',
  'ticket',
  'apikey',
  'accesskey',
  'privatekey',
  'signingkey',
  'authkey',
  'secretkey',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'sessionid',
  'clientsecret',
]);

const PARAM_KEY_TOKENS = new Set([
  ...STRUCTURED_KEY_TOKENS,
  'key',
  'keys',
  'code',
  'session',
  'access',
  'private',
  'signing',
  'sign',
  'pass',
]);

const COMPOUND_PREFIX =
  'api|access|private|auth|signing|sign|secret|client|session|refresh|master|app|encryption|service|account|license';
const COMPOUND_KEY_RE = new RegExp(`(?:${COMPOUND_PREFIX})key$`);
const COMPOUND_TOKEN_RE = /(?:access|refresh|id|session|auth)token$/;
const COMPOUND_EXACT = new Set(['apikey', 'clientsecret', 'sessionid', 'userinfo', 'setcookie']);

export function splitKeyTokens(raw: string): string[] {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function compactKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function compoundKeySensitive(raw: string): boolean {
  const compact = compactKey(raw);
  if (!compact) return false;
  if (COMPOUND_EXACT.has(compact)) return true;
  if (COMPOUND_KEY_RE.test(compact)) return true;
  return COMPOUND_TOKEN_RE.test(compact);
}

/** 结构化对象键：匹配敏感键名（保留裸 `key`/`code` 业务标识，避免误伤）。 */
export function isSensitiveKey(key: unknown): boolean {
  const raw = String(key ?? '');
  if (!raw) return false;
  for (const candidate of decodeVariants(raw)) {
    if (compoundKeySensitive(candidate)) return true;
    if (splitKeyTokens(candidate).some((token) => STRUCTURED_KEY_TOKENS.has(token))) return true;
  }
  return false;
}

/** URL query/fragment 与自由文本参数名：覆盖任意大小写/分隔符/编码变体的敏感参数。 */
export function isSensitiveQueryKey(key: unknown): boolean {
  const raw = String(key ?? '');
  if (!raw) return false;
  for (const candidate of decodeVariants(raw)) {
    if (compoundKeySensitive(candidate)) return true;
    if (splitKeyTokens(candidate).some((token) => PARAM_KEY_TOKENS.has(token))) return true;
  }
  return false;
}

/** 自由文本键值对键名：避免把 `Access-Control-Allow-Origin` 类多段头误判为敏感 `access`。 */
export function isSensitiveFreeTextKey(key: string): boolean {
  if (!key) return false;
  for (const candidate of decodeVariants(key)) {
    if (compoundKeySensitive(candidate)) return true;
    const tokens = splitKeyTokens(candidate);
    if (tokens.length === 1 && PARAM_KEY_TOKENS.has(tokens[0])) return true;
  }
  return false;
}

const PARAM_KEY_ALTERNATIVES = [
  'access[._-]?token',
  'refresh[._-]?token',
  'auth[._-]?token',
  'session[._-]?id',
  'client[._-]?secret',
  'x[._-]?api[._-]?key',
  'api[._-]?key',
  'access[._-]?key',
  'private[._-]?key',
  'auth[._-]?key',
  'signing[._-]?key',
  'sign[._-]?key',
  'secret[._-]?key',
  'client[._-]?key',
  'session[._-]?key',
  'master[._-]?key',
  'app[._-]?key',
  'encryption[._-]?key',
  'service[._-]?key',
  'account[._-]?key',
  'license[._-]?key',
  'id[._-]?token',
  'apikey',
  'set-cookie',
  'authorization',
  'credentials',
  'credential',
  'signature',
  'password',
  'passwd',
  'passphrase',
  'cookie',
  'secret',
  'ticket',
  'userinfo',
  'bearer',
  'header',
  'session',
  'token',
  'code',
  'auth',
  'key',
  'keys',
  'sig',
  'pwd',
  'access',
  'pass',
  'sign',
];
const PARAM_KEY_SOURCE = [...new Set(PARAM_KEY_ALTERNATIVES)]
  .sort((left, right) => right.length - left.length)
  .join('|');
export const PARAM_KEY_PATTERN = String.raw`(?<![A-Za-z0-9])(?:${PARAM_KEY_SOURCE})(?![A-Za-z0-9])`;

function isWhitespaceCode(code: number): boolean {
  return code <= 32 || code === 0xa0 || code === 0x3000 || code === 0xfeff;
}

export function skipWhitespace(text: string, index: number, limit: number): number {
  let pos = index;
  while (pos < limit) {
    const code = text.charCodeAt(pos);
    if (isWhitespaceCode(code)) {
      pos += 1;
      continue;
    }
    const next = text[pos + 1];
    if (text[pos] === '\\' && (next === 'n' || next === 'r' || next === 't')) {
      pos += 2;
      continue;
    }
    break;
  }
  return pos;
}

export function splitUrlToken(raw: string): ParsedUrl | null {
  const match = /^([A-Za-z][A-Za-z0-9+.-]*:)?\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/.exec(raw);
  if (!match) return null;
  return {
    prefix: match[1] || '',
    authority: match[2] || '',
    path: match[3] || '',
    query: match[4] === undefined ? null : match[4].slice(1),
    fragment: match[5] === undefined ? null : match[5].slice(1),
  };
}

export function splitAuthority(authority: string): { userinfo: string | null; host: string } {
  const at = authority.lastIndexOf('@');
  if (at < 0) return { userinfo: null, host: authority };
  return { userinfo: authority.slice(0, at), host: authority.slice(at + 1) };
}

export function hostOfParsed(parsed: ParsedUrl): string {
  return splitAuthority(parsed.authority).host.toLowerCase();
}
