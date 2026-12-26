/*
 * 版本快照共享脱敏入口（普通聚合与 MCP 版本共用、旧 profile 行读取/恢复共用）。
 *
 * - 结构化递归：敏感键整值替换为内部标记，非敏感键名与值都做字符串脱敏（对象键自身含 URL/JSON/凭据同样脱敏）。
 * - 可解析 JSON 先 parse → 递归 sanitize → stringify；嵌入/异常/单引号/截断 JSON 片段走自由文本兜底。
 * - 自由文本覆盖任意 scheme/协议相对 URL、嵌套与其他 URL path/query/fragment 中的 //userinfo、非空白/相邻多 URL、
 *   任意大小写/分隔符/编码敏感参数、多行/空白/引号/转义/截断/嵌套对象数组键值对、Authorization/Cookie/Bearer/Basic。
 * - 字符串与 URL 值均做有限轮次 percent/JSON 转义解码前后检测；脱敏后再次扫描，对已检出的
 *   敏感形态（userinfo、敏感键值/CLI 参数、嵌套编码 URL 等）失败关闭整段替换为内部标记
 *   （并可通过 RedactionReport 计数告警）；本实现覆盖已知结构化形态，不声称覆盖一切混淆。
 * - 脱敏占位内部用 REDACTION_MARKER 精确标记，展示/哈希映射为 ••••；用户字面 •••• 原样保留。
 */
import { maskSensitivePairs, scanSensitivePairs } from './version-redaction-free.js';
import {
  currentAuthSchemeValue,
  currentHeaderMap,
  currentKeyValue,
  currentPairValue,
} from './version-redaction-current.js';
import {
  OMITTED_SNAPSHOT_KEY,
  REDACTION_MARKER,
  VERSION_PLACEHOLDER,
  VERSION_SNAPSHOT_MAX_BYTES,
  containsRedactionMarker,
  displayRedactionText,
  hostOfParsed,
  isMaskedText,
  isRecord,
  isSensitiveFreeTextKey,
  isSensitiveKey,
  isSensitiveQueryKey,
  decodeVariants,
  percentDecodeVariants,
  safeDecode,
  splitAuthority,
  splitUrlToken,
  stripRedactionMarkers,
} from './version-redaction-text.js';
import { sanitizeUrlOccurrences } from './version-redaction-url.js';
import {
  maskAuthSchemes,
  scanUrlTokens,
  variantHasSensitiveMaterial,
} from './version-redaction-scan.js';

export {
  OMITTED_SNAPSHOT_KEY,
  REDACTION_MARKER,
  VERSION_PLACEHOLDER,
  VERSION_SNAPSHOT_MAX_BYTES,
  containsRedactionMarker,
  currentAuthSchemeValue,
  currentHeaderMap,
  currentKeyValue,
  currentPairValue,
  displayRedactionText,
  hostOfParsed,
  isMaskedText,
  isRecord,
  isSensitiveFreeTextKey,
  isSensitiveKey,
  isSensitiveQueryKey,
  decodeVariants,
  percentDecodeVariants,
  safeDecode,
  scanSensitivePairs,
  scanUrlTokens,
  splitAuthority,
  splitUrlToken,
  stripRedactionMarkers,
};

export type { ParsedUrl, ParsedUrlToken } from './version-redaction-text.js';

export interface RedactionReport {
  fallbackCount: number;
}

const MAX_JSON_DEPTH = 8;
const MAX_STRING_DEPTH = 64;
const MAX_VALUE_DEPTH = 64;
const MAX_JSON_FRAGMENT_ATTEMPTS = 500;

function recordFallback(report?: RedactionReport): void {
  if (report) report.fallbackCount += 1;
}

export function isJsonContainerText(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 2) return false;
  return (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  );
}

function tryJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function sanitizeJsonContainer(
  text: string,
  depth: number,
  report?: RedactionReport,
): string | null {
  const trimmed = text.trim();
  const parsed = tryJsonParse(trimmed);
  if (parsed === undefined) return null;
  if (typeof parsed === 'string') {
    const sanitized = sanitizeString(parsed, depth + 1, report);
    try {
      return JSON.stringify(sanitized);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const sanitized = sanitizeValue(parsed, depth + 1, true, report);
  try {
    return JSON.stringify(sanitized);
  } catch {
    return null;
  }
}

function trySanitizeJsonText(text: string, depth: number, report?: RedactionReport): string | null {
  if (depth >= MAX_JSON_DEPTH) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (isJsonContainerText(trimmed)) return sanitizeJsonContainer(trimmed, depth, report);
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    const parsed = tryJsonParse(trimmed);
    if (typeof parsed === 'string') return sanitizeJsonContainer(trimmed, depth, report);
  }
  return null;
}

function findJsonClose(text: string, openIndex: number): number {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (let index = openIndex; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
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

function sanitizeJsonFragmentSpan(
  span: string,
  depth: number,
  report?: RedactionReport,
): string | null {
  if (depth >= MAX_JSON_DEPTH) return null;
  const parsed = tryJsonParse(span);
  if (!parsed || typeof parsed !== 'object') return null;
  try {
    return JSON.stringify(sanitizeValue(parsed, depth + 1, true, report));
  } catch {
    return null;
  }
}

function sanitizeJsonFragments(text: string, depth: number, report?: RedactionReport): string {
  if (!text.includes('{') && !text.includes('[')) return text;
  let out = '';
  let index = 0;
  let attempts = 0;
  while (index < text.length) {
    const char = text[index];
    if (char !== '{' && char !== '[') {
      out += char;
      index += 1;
      continue;
    }
    attempts += 1;
    if (attempts > MAX_JSON_FRAGMENT_ATTEMPTS) {
      out += text.slice(index);
      break;
    }
    const close = findJsonClose(text, index);
    if (close < 0) {
      out += char;
      index += 1;
      continue;
    }
    const span = text.slice(index, close + 1);
    const sanitized = sanitizeJsonFragmentSpan(span, depth, report);
    if (sanitized === null) {
      out += char;
      index += 1;
      continue;
    }
    out += sanitized;
    index = close + 1;
  }
  return out;
}

function variantHasResidue(variant: string): boolean {
  if (variantHasSensitiveMaterial(variant)) return true;
  for (const pair of scanSensitivePairs(variant)) {
    const content = variant.slice(pair.contentStart, pair.contentEnd).trim();
    if (content && !isMaskedText(content)) return true;
  }
  return false;
}

/** 脱敏后再次扫描：任意解码变体中仍检出 userinfo/敏感键值/CLI 参数/嵌套编码 URL 等即视为失败关闭。 */
export function hasSensitiveResidue(text: string): boolean {
  if (!text) return false;
  for (const variant of decodeVariants(text)) {
    if (variantHasResidue(variant)) return true;
  }
  return false;
}

function sanitizeStringCore(value: string, depth: number, report?: RedactionReport): string {
  let out = sanitizeJsonFragments(value, depth, report);
  out = sanitizeUrlOccurrences(out);
  out = maskAuthSchemes(out);
  out = maskSensitivePairs(out);
  return out;
}

/** 自由文本/字符串脱敏：可解析 JSON 结构化，嵌入片段解析，其余多模式兜底 + 失败关闭。 */
export function sanitizeString(value: string, depth = 0, report?: RedactionReport): string {
  if (!value) return value;
  if (value === REDACTION_MARKER || value === VERSION_PLACEHOLDER) return value;
  if (depth > MAX_STRING_DEPTH) {
    recordFallback(report);
    return REDACTION_MARKER;
  }
  if (tryJsonContainerValue(value, depth)) {
    const fromJson = trySanitizeJsonText(value, depth, report);
    if (fromJson !== null) return fromJson;
  }
  return sanitizeFreeText(value, depth, report);
}

function tryJsonContainerValue(value: string, depth: number): boolean {
  if (depth >= MAX_JSON_DEPTH) return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (isJsonContainerText(trimmed)) return true;
  return trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"');
}

function sanitizeFreeText(value: string, depth: number, report?: RedactionReport): string {
  const sanitized = sanitizeStringCore(value, depth, report);
  if (hasSensitiveResidue(sanitized)) {
    recordFallback(report);
    return REDACTION_MARKER;
  }
  return sanitized;
}

function isSensitiveRecordKey(key: string, strictKeys: boolean): boolean {
  return strictKeys ? isSensitiveKey(key) || isSensitiveQueryKey(key) : isSensitiveKey(key);
}

function sanitizeRecord(
  value: Record<string, unknown>,
  depth: number,
  strictKeys: boolean,
  report?: RedactionReport,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const safeKey = sanitizeString(key, depth + 1, report);
    out[safeKey] = isSensitiveRecordKey(key, strictKeys)
      ? REDACTION_MARKER
      : sanitizeValue(item, depth + 1, strictKeys, report);
  }
  return out;
}

/** 递归结构化脱敏：敏感键整值替换，键名与字符串值按 URL/JSON/自由文本规则脱敏。 */
export function sanitizeValue(
  value: unknown,
  depth = 0,
  strictKeys = false,
  report?: RedactionReport,
): unknown {
  if (depth > MAX_VALUE_DEPTH) {
    recordFallback(report);
    return REDACTION_MARKER;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, depth + 1, strictKeys, report));
  }
  if (isRecord(value)) return sanitizeRecord(value, depth, strictKeys, report);
  if (typeof value === 'string') return sanitizeString(value, depth, report);
  return value;
}

export function sanitizeVersionValue(value: unknown, report?: RedactionReport): unknown {
  return sanitizeValue(value, 0, false, report);
}

export function omittedSnapshotStub(): Record<string, unknown> {
  return { [OMITTED_SNAPSHOT_KEY]: true };
}

export function isOmittedSnapshot(value: unknown): boolean {
  return isRecord(value) && value[OMITTED_SNAPSHOT_KEY] === true;
}

export function unquoteValue(raw: string): string {
  if (raw.length >= 2) {
    const first = raw[0];
    const last = raw[raw.length - 1];
    if ((first === '"' || first === "'") && first === last) return raw.slice(1, -1);
  }
  return raw;
}

export function quoteLike(raw: string, value: string): string {
  if (raw.startsWith('"') && raw.endsWith('"')) return `"${value}"`;
  if (raw.startsWith("'") && raw.endsWith("'")) return `'${value}'`;
  return value;
}

/**
 * 不可见字符区间表（批次 6，01 §4.2 组二）：Unicode 类别 Cc（C0/DEL/C1）+ Cf（格式字符）
 * 的显式枚举——Node/浏览器标准库不带类别表，这里按 Unicode 15 的 Cf 定义列全区间，
 * 含语言标签字符（Tag：U+E0001 与 U+E0020–U+E007F）、U+2060–U+2064（零宽连接族）、
 * U+FEFF（BOM/零宽不间断空格）与 U+00AD（软连字符）。
 * 前端 `web/src/pages/ai-workbench/timeline-group.tsx` 的 stripCandidateChars 与本表逐条一致
 * （两处改动必须同步）；测试锁定同一组代表字符。
 */
export const INVISIBLE_CODE_RANGES: ReadonlyArray<readonly [number, number]> = Object.freeze([
  [0x0, 0x1f], // C0
  [0x7f, 0x9f], // DEL + C1
  [0xad, 0xad], // 软连字符
  [0x600, 0x605], // 阿拉伯数字标记族
  [0x61c, 0x61c], // 阿拉伯字母标记
  [0x6dd, 0x6dd], // 阿拉伯节末标记
  [0x70f, 0x70f], // 叙利亚缩语标记
  [0x890, 0x891], // 阿拉伯页码标记
  [0x8e2, 0x8e2], // 阿拉伯数字符号居上
  [0x180e, 0x180e], // 蒙文元音分隔符（已弃用）
  [0x200b, 0x200f], // 零宽字符 + 双向标记
  [0x202a, 0x202e], // 双向格式化
  [0x2060, 0x2064], // 词连接符族
  [0x2066, 0x206f], // 双向隔离 + 保留格式字符
  [0xfeff, 0xfeff], // BOM / 零宽不间断空格
  [0xfff9, 0xfffb], // 行间注解
  [0x110bd, 0x110bd], // 端文数字符号
  [0x110cd, 0x110cd], // 端文章节标记
  [0x13430, 0x1343f], // 埃及圣书字格式符
  [0x1bca0, 0x1bca3], // 谚文注音连接
  [0x1d173, 0x1d17a], // 音乐记谱格式符
  [0xe0001, 0xe0001], // 语言标签（Tag）起始
  [0xe0020, 0xe007f], // 语言标签字符（Tag chars）
] as const);

/** 码点是否属于 Cc+Cf 不可见集合（批次 6 扩展，供澄清候选剥离与测试共用）。 */
export function isInvisibleCodePoint(code: number): boolean {
  return INVISIBLE_CODE_RANGES.some(([start, end]) => code >= start && code <= end);
}

/**
 * 剥 Unicode Cc+Cf 不可见字符（批次 4 返工 M-4，批次 6 扩到全类别）：澄清候选名称等
 * 进入模型上下文前去掉不可见字符，防「所见非所发」；不使用正则字面量（规避 no-control-regex）。
 */
export function stripControlChars(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (!isInvisibleCodePoint(code)) out += ch;
  }
  return out;
}
