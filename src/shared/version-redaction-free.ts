/*
 * 版本快照自由文本脱敏：带引号/转义/单引号/多行/截断键值对、嵌套对象/数组值、
 * Authorization/Cookie 头、Bearer/Basic 方案、空格分隔 CLI 参数与当前文本取值（恢复回填）。
 * URL/编码嵌套凭据见 version-redaction-url.ts；结构化递归见 version-redaction.ts。
 */
import {
  isSensitiveFreeTextKey,
  PARAM_KEY_PATTERN,
  REDACTION_MARKER,
  skipWhitespace,
  VERSION_PLACEHOLDER,
} from './version-redaction-text.js';

const HEADER_KEYS = new Set(['cookie', 'set-cookie', 'authorization']);
const QUOTE_TOKENS = ['\\"', "\\'", '"', "'"];
const PAIR_SEPARATORS = new Set([':', '=', '：', '＝']);
const SHORT_FLAG_KEYS: Record<string, string> = {
  p: 'password',
  t: 'token',
  k: 'key',
  s: 'secret',
};
const VALUE_DELIMITER_CHARS = new Set([
  ' ',
  '\t',
  '\r',
  '\n',
  ',',
  ';',
  '&',
  '#',
  '|',
  ')',
  ']',
  '}',
  '>',
  '<',
  '"',
  "'",
  '(',
  '[',
  '{',
  '，',
  '；',
  '、',
  '。',
  '）',
  '】',
  '」',
  '』',
  '》',
]);

export interface SensitivePair {
  keyName: string;
  header: boolean;
  quoteToken: string;
  closed: boolean;
  contentStart: number;
  contentEnd: number;
  nextPos: number;
}

function createParamKeyRegex(): RegExp {
  return new RegExp(PARAM_KEY_PATTERN, 'gi');
}

function quoteTokenAt(text: string, index: number): string {
  for (const token of QUOTE_TOKENS) {
    if (text.startsWith(token, index)) return token;
  }
  return '';
}

interface QuoteScan {
  close: number;
  hardStop: number;
}

function scanQuotedText(text: string, start: number, token: string): QuoteScan {
  if (token === '\\"' || token === "\\'") {
    const quote = token[1];
    let pos = start;
    while (pos < text.length) {
      if (text[pos] === '\\') {
        if (text[pos + 1] === quote) return { close: pos, hardStop: -1 };
        pos += 2;
        continue;
      }
      if (text[pos] === quote) return { close: -1, hardStop: pos };
      pos += 1;
    }
    return { close: -1, hardStop: text.length };
  }
  const quote = token;
  let pos = start;
  while (pos < text.length) {
    const char = text[pos];
    if (char === '\\' && pos + 1 < text.length) {
      pos += 2;
      continue;
    }
    if (char === quote) return { close: pos, hardStop: -1 };
    pos += 1;
  }
  return { close: -1, hardStop: text.length };
}

function lineStartBefore(text: string, index: number): number {
  let pos = index;
  while (pos > 0 && text[pos - 1] !== '\n' && text[pos - 1] !== '\r') pos -= 1;
  return pos;
}

function isKeyLinePrefix(prefix: string): boolean {
  return prefix.replace(/[\s"'`\\“”‘’]/g, '').length === 0;
}

function pairStartsAfterKey(text: string, keyEnd: number): boolean {
  let pos = keyEnd;
  const closing = quoteTokenAt(text, pos);
  if (closing) pos += closing.length;
  pos = skipWhitespace(text, pos, text.length);
  if (!PAIR_SEPARATORS.has(text[pos])) return false;
  return true;
}

function findNestedKeyBoundary(text: string, start: number, end: number): number {
  const segment = text.slice(start, end);
  const pattern = createParamKeyRegex();
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(segment)) !== null) {
    const lineStart = lineStartBefore(segment, match.index);
    if (lineStart <= 0) continue;
    if (!isKeyLinePrefix(segment.slice(lineStart, match.index))) continue;
    if (pairStartsAfterKey(segment, match.index + match[0].length)) {
      return start + lineStart;
    }
  }
  return -1;
}

function findContainerEnd(text: string, start: number): number {
  const stack: string[] = [];
  let quote = '';
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '{' || char === '[') stack.push(char === '{' ? '}' : ']');
    else if (char === '}' || char === ']') {
      if (stack[stack.length - 1] !== char) return -1;
      stack.pop();
      if (!stack.length) return index;
    }
  }
  return -1;
}

function isHeaderQuoteStop(text: string, pos: number): boolean {
  const next = text[pos + 1] ?? '';
  let after = pos + 1;
  while (after < text.length && (text[after] === ' ' || text[after] === '\t')) after += 1;
  const char = text[after] ?? '';
  return next === '' || char === ':' || char === ',' || char === '}' || char === ']';
}

function isHeaderStop(text: string, pos: number): boolean {
  const char = text[pos];
  if (char === '\r' || char === '\n') return true;
  if (char !== '"' && char !== "'") return false;
  return isHeaderQuoteStop(text, pos);
}

function scanUnquotedEnd(text: string, start: number, header: boolean): number {
  let pos = start;
  while (pos < text.length) {
    const char = text[pos];
    if (header) {
      if (isHeaderStop(text, pos)) break;
    } else if (VALUE_DELIMITER_CHARS.has(char) || char.charCodeAt(0) < 32) {
      break;
    }
    pos += 1;
  }
  if (header) {
    while (pos > start && (text[pos - 1] === ' ' || text[pos - 1] === '\t')) pos -= 1;
  }
  return pos;
}

function readQuotedValue(
  text: string,
  contentStart: number,
  quoteToken: string,
): { closed: boolean; contentStart: number; contentEnd: number; nextPos: number } {
  const scan = scanQuotedText(text, contentStart, quoteToken);
  if (scan.close < 0) {
    const end = scan.hardStop;
    return {
      closed: false,
      contentStart,
      contentEnd: end,
      nextPos: Math.min(end, text.length),
    };
  }
  const closeAt = scan.close;
  const boundary = findNestedKeyBoundary(text, contentStart, closeAt);
  if (boundary >= 0) {
    return { closed: false, contentStart, contentEnd: boundary, nextPos: boundary };
  }
  return {
    closed: true,
    contentStart,
    contentEnd: closeAt,
    nextPos: closeAt + quoteToken.length,
  };
}

function readPairValue(
  text: string,
  index: number,
  header: boolean,
): {
  quoteToken: string;
  closed: boolean;
  contentStart: number;
  contentEnd: number;
  nextPos: number;
} {
  const quoteToken = quoteTokenAt(text, index);
  if (quoteToken) {
    const contentStart = index + quoteToken.length;
    return { quoteToken, ...readQuotedValue(text, contentStart, quoteToken) };
  }
  if (text[index] === '{' || text[index] === '[') {
    const end = findContainerEnd(text, index);
    if (end < 0) {
      return {
        quoteToken: '',
        closed: false,
        contentStart: index,
        contentEnd: text.length,
        nextPos: text.length,
      };
    }
    return {
      quoteToken: '',
      closed: true,
      contentStart: index,
      contentEnd: end + 1,
      nextPos: end + 1,
    };
  }
  const contentEnd = scanUnquotedEnd(text, index, header);
  return { quoteToken: '', closed: false, contentStart: index, contentEnd, nextPos: contentEnd };
}

function parsePairAfterKey(
  text: string,
  keyMatch: RegExpExecArray,
  keyName: string,
): SensitivePair | null {
  const keyEnd = keyMatch.index + keyMatch[0].length;
  let pos = keyEnd;
  const closingKeyQuote = quoteTokenAt(text, pos);
  if (closingKeyQuote) pos += closingKeyQuote.length;
  pos = skipWhitespace(text, pos, text.length);
  const separator = text[pos];
  if (!PAIR_SEPARATORS.has(separator)) return null;
  pos = skipWhitespace(text, pos + 1, text.length);
  while ((separator === '=' || separator === '＝') && text[pos] === '=') {
    pos = skipWhitespace(text, pos + 1, text.length);
  }
  if (pos >= text.length) return null;
  const header = HEADER_KEYS.has(keyName.toLowerCase());
  const value = readPairValue(text, pos, header);
  if (value.contentEnd <= value.contentStart) return null;
  return { keyName: keyName.toLowerCase(), header, ...value };
}

function scanKeyPairs(text: string): SensitivePair[] {
  const pairs: SensitivePair[] = [];
  const pattern = createParamKeyRegex();
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const pair = parsePairAfterKey(text, match, match[0]);
    if (!pair) {
      pattern.lastIndex = match.index + 1;
      continue;
    }
    pairs.push(pair);
    pattern.lastIndex = Math.max(pair.nextPos, match.index + 1);
  }
  return pairs;
}

function cliFlagKeyName(name: string, dashes: number): string | null {
  const lower = name.toLowerCase();
  if (dashes === 1 && lower.length === 1) return SHORT_FLAG_KEYS[lower] ?? null;
  if (!isSensitiveFreeTextKey(lower)) return null;
  return lower.replace(/-/g, '_');
}

function parseCliPair(text: string, match: RegExpExecArray): SensitivePair | null {
  const raw = match[0];
  const dashes = raw.startsWith('--') ? 2 : 1;
  const keyName = cliFlagKeyName(match[1], dashes);
  if (!keyName) return null;
  let pos = match.index + raw.length;
  const sep = text[pos];
  let hadSeparator = false;
  if (sep === '=' || sep === ':') {
    if (dashes === 2) return null;
    pos += 1;
    hadSeparator = true;
  }
  const next = skipWhitespace(text, pos, text.length);
  if (next === pos && !hadSeparator) return null;
  if (next >= text.length) return null;
  const value = readPairValue(text, next, false);
  if (value.contentEnd <= value.contentStart) return null;
  return { keyName, header: false, ...value };
}

function scanCliPairs(text: string): SensitivePair[] {
  const pairs: SensitivePair[] = [];
  const pattern = /(?<![A-Za-z0-9])--?([A-Za-z][A-Za-z0-9._-]*)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const pair = parseCliPair(text, match);
    if (!pair) continue;
    pairs.push(pair);
    pattern.lastIndex = Math.max(pair.nextPos, match.index + 1);
  }
  return pairs;
}

export function scanSensitivePairs(text: string): SensitivePair[] {
  if (!text) return [];
  const pairs = scanKeyPairs(text);
  const existing = [...pairs];
  for (const pair of scanCliPairs(text)) {
    const overlaps = existing.some(
      (item) => pair.contentStart < item.contentEnd && item.contentStart < pair.contentEnd,
    );
    if (!overlaps) pairs.push(pair);
  }
  return pairs.sort((a, b) => a.contentStart - b.contentStart || a.contentEnd - b.contentEnd);
}

function alreadyMasked(content: string): boolean {
  const trimmed = content.trim();
  return trimmed === REDACTION_MARKER || trimmed === VERSION_PLACEHOLDER;
}

export function maskSensitivePairs(text: string): string {
  const pairs = scanSensitivePairs(text);
  if (!pairs.length) return text;
  let out = '';
  let position = 0;
  for (const pair of pairs) {
    if (pair.contentStart < position) continue;
    const content = text.slice(pair.contentStart, pair.contentEnd);
    if (!alreadyMasked(content)) {
      out += text.slice(position, pair.contentStart);
      out += REDACTION_MARKER;
      position = pair.contentEnd;
    } else {
      out += text.slice(position, pair.nextPos);
      position = pair.nextPos;
    }
  }
  out += text.slice(position);
  return out;
}
