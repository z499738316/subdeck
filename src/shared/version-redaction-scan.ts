/*
 * 版本快照共享敏感凭据形态检测（普通聚合与 MCP 版本共用）：
 * - 检测 userinfo、Authorization/Bearer、敏感键值对/CLI 参数与有限轮次解码前后编码/嵌套 URL。
 * URL 扫描见 version-redaction-url-scan.ts；实际脱敏见 version-redaction-url.ts；
 * 结构化递归与失败关闭见 version-redaction.ts。
 */
import {
  isMaskedText,
  isSensitiveFreeTextKey,
  decodeVariants,
  REDACTION_MARKER,
  splitAuthority,
} from './version-redaction-text.js';
import { hasUnmaskedProtocolAuthority, scanUrlTokens } from './version-redaction-url-scan.js';
import { scanSensitivePairs } from './version-redaction-free.js';

export { scanUrlTokens };

function hasUnmaskedUserinfo(text: string): boolean {
  for (const token of scanUrlTokens(text)) {
    if (!token.parsed) continue;
    const { userinfo } = splitAuthority(token.parsed.authority);
    if (userinfo !== null && !isMaskedText(userinfo)) return true;
  }
  return hasUnmaskedProtocolAuthority(text);
}

function hasUnmaskedAuthScheme(text: string): boolean {
  const pattern = /\b(Bearer|Basic)\s+([^\s"',;&)\]}|]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (!isMaskedText(match[2])) return true;
  }
  return false;
}

function isKeyChar(char: string): boolean {
  if (!char) return false;
  const code = char.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    char === '_' ||
    char === '.' ||
    char === '-'
  );
}

function isQuoteOrEscape(char: string): boolean {
  return (
    char === '"' ||
    char === "'" ||
    char === '\\' ||
    char === '“' ||
    char === '”' ||
    char === '‘' ||
    char === '’'
  );
}

function skipSpaceForward(text: string, index: number): number {
  let pos = index;
  while (pos < text.length) {
    if (isSpaceChar(text[pos])) {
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

function isSpaceChar(char: string): boolean {
  if (!char) return false;
  const code = char.charCodeAt(0);
  return code <= 32 || code === 0xa0 || code === 0x3000 || code === 0xfeff;
}

function skipSpaceBackward(text: string, index: number): number {
  let pos = index;
  while (pos > 0) {
    if (isSpaceChar(text[pos - 1])) {
      pos -= 1;
      continue;
    }
    const prev = text[pos - 2];
    if (pos >= 2 && text[pos - 1] === 't' && prev === '\\') {
      pos -= 2;
      continue;
    }
    if (pos >= 2 && (text[pos - 1] === 'n' || text[pos - 1] === 'r') && prev === '\\') {
      pos -= 2;
      continue;
    }
    break;
  }
  return pos;
}

function readKeyBackward(text: string, sepIndex: number): string {
  let end = skipSpaceBackward(text, sepIndex);
  while (end > 0 && isQuoteOrEscape(text[end - 1])) end -= 1;
  end = skipSpaceBackward(text, end);
  let start = end;
  while (start > 0 && isKeyChar(text[start - 1])) start -= 1;
  if (end - start > 64) return '';
  return text.slice(start, end);
}

function quoteTokenAt(text: string, index: number): string {
  if (text[index] === '\\' && (text[index + 1] === '"' || text[index + 1] === "'")) {
    return text.slice(index, index + 2);
  }
  return text[index] === '"' || text[index] === "'" ? text[index] : '';
}

function scanQuotedEnd(text: string, start: number, token: string): number {
  if (token.length === 2) {
    const quote = token[1];
    let pos = start;
    while (pos < text.length) {
      if (text[pos] === '\\') {
        if (text[pos + 1] === quote) return pos;
        pos += 2;
        continue;
      }
      if (text[pos] === quote) return pos;
      pos += 1;
    }
    return text.length;
  }
  let pos = start;
  while (pos < text.length) {
    const char = text[pos];
    if (char === '\\' && pos + 1 < text.length) {
      pos += 2;
      continue;
    }
    if (char === token) return pos;
    pos += 1;
  }
  return text.length;
}

function isValueStop(char: string): boolean {
  if (isSpaceChar(char)) return true;
  if (char.charCodeAt(0) < 32) return true;
  return '"\'`,;#&|<>)]}'.includes(char);
}

function readQuotedValue(text: string, pos: number, token: string): string | null {
  const contentStart = pos + token.length;
  const content = text.slice(contentStart, scanQuotedEnd(text, contentStart, token));
  return content === '' ? null : content;
}

function readUnquotedValue(text: string, pos: number): string | null {
  let end = pos;
  while (end < text.length && !isValueStop(text[end])) end += 1;
  if (end === pos) return null;
  return text.slice(pos, end);
}

function readValueForward(text: string, startIndex: number): string | null {
  let pos = skipSpaceForward(text, startIndex);
  if (text[pos] === '=') {
    pos = skipSpaceForward(text, pos + 1);
  }
  if (pos >= text.length) return null;
  const token = quoteTokenAt(text, pos);
  if (token) return readQuotedValue(text, pos, token);
  return readUnquotedValue(text, pos);
}

function hasSensitivePairShape(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char !== ':' && char !== '=' && char !== '：' && char !== '＝') continue;
    if (char === ':' && text.startsWith('://', index)) continue;
    const key = readKeyBackward(text, index);
    if (!key || !isSensitiveFreeTextKey(key)) continue;
    const value = readValueForward(text, index + 1);
    if (value !== null && !isMaskedText(value)) return true;
  }
  return false;
}

function hasUnmaskedSensitivePair(text: string): boolean {
  for (const pair of scanSensitivePairs(text)) {
    const content = text.slice(pair.contentStart, pair.contentEnd).trim();
    if (content && !isMaskedText(content)) return true;
  }
  return false;
}

/** 单个（不解码）文本是否含敏感凭据形态；供 query/fragment 值与最终失败关闭扫描复用。 */
export function variantHasSensitiveMaterial(text: string): boolean {
  if (!text) return false;
  if (hasUnmaskedUserinfo(text)) return true;
  if (hasUnmaskedAuthScheme(text)) return true;
  if (hasSensitivePairShape(text)) return true;
  return hasUnmaskedSensitivePair(text);
}

/** 对原值及有限轮次 percent/JSON 转义解码变体检测敏感凭据形态。 */
export function valueContainsSensitiveMaterial(value: string): boolean {
  if (!value) return false;
  for (const variant of decodeVariants(value)) {
    if (variantHasSensitiveMaterial(variant)) return true;
  }
  return false;
}

const AUTH_SCHEME_PATTERN = /\b(Bearer|Basic)\s+([^\s"',;&)\]}|]+)/gi;

export function maskAuthSchemes(text: string): string {
  return text.replace(
    AUTH_SCHEME_PATTERN,
    (_match, scheme: string) => `${scheme} ${REDACTION_MARKER}`,
  );
}
