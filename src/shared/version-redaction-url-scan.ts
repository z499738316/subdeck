/*
 * 版本快照共享 URL 扫描（普通聚合与 MCP 版本共用）：
 * - 任意 scheme URL、协议相对 URL（含嵌套在外层 URL path/query/fragment 的 //userinfo）；
 * - URL userinfo / query 值内未编码分隔符（`)` `,` `;` `'` `(` 空格等）按上下文续接识别。
 * 脱敏见 version-redaction-url.ts；敏感形态检测见 version-redaction-scan.ts。
 */
import { isMaskedText, splitUrlToken } from './version-redaction-text.js';
import type { ParsedUrlToken } from './version-redaction-text.js';

const URL_DELIMITER_CHARS = new Set([
  '"',
  "'",
  '<',
  '>',
  '|',
  ',',
  ';',
  ')',
  ']',
  '}',
  '（',
  '）',
  '，',
  '；',
  '、',
  '。',
  '！',
  '？',
  '：',
  '【',
  '】',
  '「',
  '」',
  '『',
  '』',
  '《',
  '》',
  '“',
  '”',
  '‘',
  '’',
]);
const EXTENDABLE_URL_DELIMITERS = new Set(["'", ',', ';', ')', '(']);
const HARD_URL_DELIMITERS = new Set(
  [...URL_DELIMITER_CHARS].filter((char) => !EXTENDABLE_URL_DELIMITERS.has(char)),
);
const URL_VALUE_LOOKAHEAD = 256;

function isUrlDelimiter(char: string): boolean {
  if (!char) return true;
  if (char.charCodeAt(0) <= 32) return true;
  return URL_DELIMITER_CHARS.has(char);
}

function isSpaceLike(char: string): boolean {
  if (!char) return false;
  const code = char.charCodeAt(0);
  return code === 32 || code === 9 || code === 0xa0 || code === 0x3000 || code === 0xfeff;
}

function isHardUrlDelimiter(char: string): boolean {
  if (!char) return true;
  const code = char.charCodeAt(0);
  if (code < 32) return char !== '\t';
  if (isSpaceLike(char)) return false;
  return HARD_URL_DELIMITERS.has(char);
}

function isSchemeChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 43 ||
    code === 45 ||
    code === 46
  );
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

/** 返回从 colon 位置的 `://` 归属的 scheme 起点；非 scheme 返回 -1。 */
function schemeStartBefore(text: string, colonIndex: number, floor: number): number {
  if (text.slice(colonIndex, colonIndex + 3) !== '://') return -1;
  let start = colonIndex;
  while (start > floor && isSchemeChar(text.charCodeAt(start - 1))) start -= 1;
  while (start < colonIndex && !isAsciiLetter(text.charCodeAt(start))) start += 1;
  return start < colonIndex ? start : -1;
}

function isNestedProtocolRelative(text: string, index: number): boolean {
  const next = index + 2 < text.length ? text[index + 2] : '';
  return Boolean(next) && !isUrlDelimiter(next) && !'/?#'.includes(next);
}

/** 从游标起在有限范围内寻找可续接的 `@`（用于识别含未编码分隔符的 userinfo）。 */
function findAtAhead(text: string, from: number, allowSpace: boolean): number {
  const limit = Math.min(text.length, from + URL_VALUE_LOOKAHEAD);
  for (let index = from; index < limit; index += 1) {
    const char = text[index];
    if (char === '@') return index;
    if (isHardUrlDelimiter(char)) return -1;
    if ('/?#'.includes(char)) return -1;
    if (!allowSpace && isSpaceLike(char)) return -1;
  }
  return -1;
}

function hostLooksLikeAddress(text: string, at: number): boolean {
  let pos = at + 1;
  let host = '';
  while (pos < text.length && host.length < 128) {
    const char = text[pos];
    if (isHardUrlDelimiter(char) || isSpaceLike(char) || '/?#'.includes(char)) break;
    host += char;
    pos += 1;
  }
  return host.includes('.') || host.includes(':');
}

function prefixHasUserinfoColon(prefix: string): boolean {
  const colon = prefix.indexOf(':');
  if (colon < 0) return false;
  return /[^0-9]/.test(prefix.slice(colon + 1));
}

function canExtendAuthority(text: string, start: number, index: number): boolean {
  const char = text[index];
  const space = isSpaceLike(char);
  if (!space && !EXTENDABLE_URL_DELIMITERS.has(char)) return false;
  if (space) {
    const prefix = text.slice(start, index);
    const userinfoColon = prefixHasUserinfoColon(prefix);
    if (prefix.includes(':') && !userinfoColon) return false;
    if (!userinfoColon && (prefix.includes('.') || !prefix)) return false;
  }
  const at = findAtAhead(text, index + 1, space);
  if (at < 0) return false;
  if (!space) return true;
  return hostLooksLikeAddress(text, at);
}

function findAuthorityEnd(text: string, start: number): number {
  let index = start;
  while (index < text.length) {
    const char = text[index];
    if (char === '/' || char === '?' || char === '#') break;
    if (isHardUrlDelimiter(char)) break;
    if (isUrlDelimiter(char) || isSpaceLike(char)) {
      if (!canExtendAuthority(text, start, index)) break;
    }
    index += 1;
  }
  return index;
}

/** path/query/fragment 中分隔符后仍有 URL 值字符时才视为值的一部分。 */
function hasValueAfterDelimiter(text: string, index: number): boolean {
  let pos = index + 1;
  for (let steps = 0; pos < text.length && steps < 8; steps += 1) {
    const char = text[pos];
    if (isHardUrlDelimiter(char) || isSpaceLike(char)) return false;
    if (!EXTENDABLE_URL_DELIMITERS.has(char)) return true;
    pos += 1;
  }
  return false;
}

function scanUrlEnd(text: string, start: number): number {
  let index = findAuthorityEnd(text, start);
  if (index >= text.length || !'/?#'.includes(text[index])) return index;
  while (index < text.length) {
    const char = text[index];
    if (char === ':' && text.startsWith('://', index)) {
      const nested = schemeStartBefore(text, index, start);
      if (nested > start) return nested;
    }
    if (char === '/' && text[index + 1] === '/' && index > start) {
      if (isNestedProtocolRelative(text, index)) return index;
    }
    if (isHardUrlDelimiter(char)) break;
    if (isUrlDelimiter(char) || isSpaceLike(char)) {
      if (!hasValueAfterDelimiter(text, index)) break;
    }
    index += 1;
  }
  return index;
}

function authorityLooksLikeHost(text: string, start: number): boolean {
  const authority = text.slice(start, findAuthorityEnd(text, start));
  if (!authority) return false;
  return authority.includes('@') || authority.includes('.');
}

function collectSchemeSpans(text: string, spans: Array<{ start: number; end: number }>) {
  const length = text.length;
  let searchFrom = 0;
  while (searchFrom < length) {
    const schemeIndex = text.indexOf('://', searchFrom);
    if (schemeIndex < 0) break;
    let start = schemeIndex;
    while (start > searchFrom && isSchemeChar(text.charCodeAt(start - 1))) start -= 1;
    while (start < schemeIndex && !isAsciiLetter(text.charCodeAt(start))) start += 1;
    if (start < schemeIndex) {
      const end = scanUrlEnd(text, schemeIndex + 3);
      spans.push({ start, end });
      searchFrom = Math.max(end, schemeIndex + 3);
    } else {
      searchFrom = schemeIndex + 3;
    }
  }
}

function collectProtocolRelativeSpans(text: string, spans: Array<{ start: number; end: number }>) {
  const length = text.length;
  let searchFrom = 0;
  while (searchFrom < length) {
    const index = text.indexOf('//', searchFrom);
    if (index < 0) break;
    const prev = index > 0 ? text.charCodeAt(index - 1) : -1;
    const next = index + 2 < length ? text[index + 2] : '';
    const covered = spans.some((span) => index >= span.start && index < span.end);
    const nextUsable = Boolean(next) && !isUrlDelimiter(next) && !'/?#'.includes(next);
    const schemePair = prev === 58;
    const prevSchemeChar = prev >= 0 && isSchemeChar(prev);
    const allowed =
      nextUsable &&
      !schemePair &&
      !covered &&
      (!prevSchemeChar || authorityLooksLikeHost(text, index + 2));
    if (allowed) {
      const end = scanUrlEnd(text, index + 2);
      spans.push({ start: index, end });
      searchFrom = end;
      continue;
    }
    searchFrom = index + 2;
  }
}

export function scanUrlTokens(text: string): ParsedUrlToken[] {
  if (!text) return [];
  const spans: Array<{ start: number; end: number }> = [];
  collectSchemeSpans(text, spans);
  collectProtocolRelativeSpans(text, spans);
  spans.sort((left, right) => left.start - right.start || left.end - right.end);
  const tokens: ParsedUrlToken[] = [];
  let lastEnd = -1;
  for (const span of spans) {
    if (span.start < lastEnd || span.end <= span.start) continue;
    const raw = text.slice(span.start, span.end);
    tokens.push({ start: span.start, end: span.end, raw, parsed: splitUrlToken(raw) });
    lastEnd = span.end;
  }
  return tokens;
}

export function hasUnmaskedProtocolAuthority(text: string): boolean {
  let from = 0;
  while (from < text.length) {
    const index = text.indexOf('//', from);
    if (index < 0) break;
    const authority = text.slice(index + 2, findAuthorityEnd(text, index + 2));
    const at = authority.lastIndexOf('@');
    if (at > 0 && !isMaskedText(authority.slice(0, at))) return true;
    from = index + 2;
  }
  return false;
}
