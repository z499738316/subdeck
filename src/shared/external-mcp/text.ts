/*
 * 外部 MCP 文本清洗与结果形状工具（Phase 4 批 7 / F9，Q-03/Q-07/Q-16/Q-18）：
 * - 第三方 title / description / schema description / 模型描述：剥控制与不可见字符，
 *   URL / IPv4 / 凭据样式 / 受保护链接 / 绝对路径归零，纯文本折叠空白后按码点截断；
 * - 不清洗普通连字符英文（刻意不复用会误伤连字符词的 sanitizeUpstreamMessage 全量行为）；
 * - 结果预截断、配置字面量收集/剥离/复检、原型键剔除、安全摘要键过滤。
 */
import { isInvisibleCodePoint, stripControlChars } from '../version-redaction.js';
import {
  EXTERNAL_ARGUMENT_BYTES_MAX,
  EXTERNAL_ARGUMENT_COUNT_MAX,
  EXTERNAL_ARGUMENT_KEY_MAX,
  EXTERNAL_ARGUMENT_KEYS_MAX,
  EXTERNAL_DESC_MAX,
  EXTERNAL_MODEL_DESC_PLACEHOLDER,
  EXTERNAL_MODEL_DESC_PREFIX,
  EXTERNAL_RESULT_CHARS_CAP,
  EXTERNAL_RESULT_MAX_CHARS,
  EXTERNAL_RESULT_NOTE,
  EXTERNAL_SCHEMA_DESC_MAX,
  EXTERNAL_SCHEMA_PROPERTY_NAME_MAX,
  EXTERNAL_TITLE_MAX,
  EXTERNAL_TITLE_PLACEHOLDER,
  EXTERNAL_TOOL_DESC_MAX,
  EXTERNAL_TOOL_DESC_PLACEHOLDER,
} from './constants.js';

const URL_PATTERN = /(?:https?:\/\/|www\.)[^\s"'<>]+/gi;
const IPV4_PATTERN =
  /\b(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}\b/g;
const CREDENTIAL_STYLE_PATTERN =
  /\b(?:sk|pk|ghp|glpat|xox[bp])[-_][A-Za-z0-9_-]{4,}|\b(?:pat_|spt_|hk_)[A-Za-z0-9._~-]*|\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const CREDENTIAL_ASSIGN_PATTERN =
  /\b(?:authorization|cookie|token|access[_-]?token|refresh[_-]?token|api[-_]?key|secret|password|passwd)\b["']?\s*[:=]\s*["']?[^\s&,;"']+/gi;
const PROTECTED_LINK_PATTERN = /\/(?:s|i|ai)\/[A-Za-z0-9._~%-]{4,}[^\s"'<>)]*/g;
const SENSITIVE_ABS_PATH_PATTERN =
  /(?<![A-Za-z0-9._-])\/(?:api|data|root|home|opt|var|etc|usr|tmp|proc|srv|mnt|run|deck)\/[^\s"'<>)]*/gi;
const MULTI_SEGMENT_ABS_PATH_PATTERN =
  /(?<![A-Za-z0-9._-])\/(?:[A-Za-z0-9._-]+\/){2,}[A-Za-z0-9._-]*/g;
const DOTDOT_PATH_PATTERN = /(?:\.\.\/)+[A-Za-z0-9._/-]+/g;
const SECRET_KEY_PREFIX_PATTERN = /^(?:sk|pk|ghp|glpat|xox[bp])[-_]/i;
const PROTO_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export function isProtoKey(key: string): boolean {
  return PROTO_KEYS.has(key);
}

export function codePointLength(value: string): number {
  return Array.from(value).length;
}

export function truncateCodePoints(value: string, max: number): string {
  if (max <= 0) return '';
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join('');
}

/** 含控制/不可见/空白字符（Q-02 名称合法性判定）。 */
export function hasControlInvisibleOrWhitespace(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (isInvisibleCodePoint(code)) return true;
    if (/\s/.test(ch)) return true;
  }
  return false;
}

/** 剥控制/不可见字符并按码点截断（不改普通文字；不折叠空白）。 */
export function stripInvisible(value: unknown, max = 0): string {
  const text = stripControlChars(String(value ?? ''));
  return max > 0 ? truncateCodePoints(text, max) : text;
}

function redactPatterns(text: string): string {
  let out = text;
  out = out.replace(URL_PATTERN, '');
  out = out.replace(PROTECTED_LINK_PATTERN, '');
  out = out.replace(SENSITIVE_ABS_PATH_PATTERN, '');
  out = out.replace(MULTI_SEGMENT_ABS_PATH_PATTERN, '');
  out = out.replace(DOTDOT_PATH_PATTERN, '');
  out = out.replace(CREDENTIAL_STYLE_PATTERN, '');
  out = out.replace(CREDENTIAL_ASSIGN_PATTERN, '');
  out = out.replace(IPV4_PATTERN, '');
  return out;
}

/**
 * 第三方自由文本清洗（纯文本）：剥控制/不可见 → URL/IPv4/凭据样式/受保护链接/绝对路径归零
 * → 折叠空白 → 按码点截断。
 */
export function cleanExternalText(value: unknown, max: number): string {
  const stripped = stripControlChars(String(value ?? ''));
  const redacted = redactPatterns(stripped).replace(/\s+/g, ' ').trim();
  return truncateCodePoints(redacted, max);
}

export function cleanExternalTitle(value: unknown): string {
  const cleaned = cleanExternalText(value, EXTERNAL_TITLE_MAX);
  return cleaned || EXTERNAL_TITLE_PLACEHOLDER;
}

export function cleanExternalToolDescription(value: unknown): string {
  const cleaned = cleanExternalText(value, EXTERNAL_TOOL_DESC_MAX);
  return cleaned || EXTERNAL_TOOL_DESC_PLACEHOLDER;
}

/** 模型侧描述：固定不可信前缀 + 清洗 ≤500；清理后为空用固定占位。 */
export function buildExternalModelDescription(value: unknown): string {
  const cleaned = cleanExternalText(value, EXTERNAL_DESC_MAX);
  if (!cleaned) return EXTERNAL_MODEL_DESC_PLACEHOLDER;
  return `${EXTERNAL_MODEL_DESC_PREFIX}${cleaned}`;
}

export function cleanSchemaDescription(value: unknown): string {
  return cleanExternalText(value, EXTERNAL_SCHEMA_DESC_MAX);
}

/** 审计/展示用名称：清洗 ≤max；清理后为空用 fallback。 */
export function cleanExternalName(value: unknown, max: number, fallback: string): string {
  const cleaned = cleanExternalText(value, max);
  return cleaned || fallback;
}

/** 参数键名单键清洗：剥控制/不可见、URL/IPv4/凭据样式归零、截断 ≤64；原型键或清洗后为空返回 null。 */
export function sanitizeArgumentKey(key: string): string | null {
  if (isProtoKey(key)) return null;
  let cleaned = redactPatterns(stripControlChars(key)).replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  cleaned = truncateCodePoints(cleaned, EXTERNAL_ARGUMENT_KEY_MAX);
  return cleaned || null;
}

export interface ExternalArgumentMeta {
  argumentKeys: string[];
  argumentCount: number;
  argumentBytes: number;
}

/** 外部参数计数夹取（0–10,000；非有限/非法值回落 0）。 */
export function clampArgumentCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(EXTERNAL_ARGUMENT_COUNT_MAX, Math.max(0, Math.floor(value)));
}

/** 外部参数字节数夹取（0–10,000,000；非有限/非法值回落 0）。 */
export function clampArgumentBytes(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(EXTERNAL_ARGUMENT_BYTES_MAX, Math.max(0, Math.floor(value)));
}

/** 外部 schema 属性名合法性（失败关闭）：非空、无控制/不可见字符、≤64 码点。 */
export function invalidSchemaPropertyName(key: unknown): boolean {
  if (typeof key !== 'string' || !key) return true;
  if (stripControlChars(key) !== key) return true;
  if (!key.trim()) return true;
  return codePointLength(key) > EXTERNAL_SCHEMA_PROPERTY_NAME_MAX;
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 外部参数元信息（审计/事件共用）：只记清洗顶层键名（≤12/≤64）、顶层键数、原始文本 UTF-8 字节数。 */
export function collectArgumentMeta(args: unknown, rawText: unknown): ExternalArgumentMeta {
  const text = typeof rawText === 'string' ? rawText : '';
  const record = isPlainRecord(args) ? args : null;
  const topKeys = record ? Object.keys(record) : [];
  const argumentKeys: string[] = [];
  for (const key of topKeys) {
    const safe = sanitizeArgumentKey(key);
    if (safe === null) continue;
    argumentKeys.push(safe);
    if (argumentKeys.length >= EXTERNAL_ARGUMENT_KEYS_MAX) break;
  }
  return {
    argumentKeys,
    argumentCount: clampArgumentCount(topKeys.length),
    argumentBytes: clampArgumentBytes(utf8Bytes(text)),
  };
}

/** 外部结果形状摘要键（后端侧双保险）：跳过 URL/IP/凭据/原型键/控制字符，限长 ≤64。 */
export function safeShapeKey(key: string): string | null {
  if (typeof key !== 'string' || !key) return null;
  if (isProtoKey(key)) return null;
  const stripped = stripControlChars(key).replace(/\s+/g, ' ').trim();
  if (!stripped) return null;
  if (
    stripped.includes('://') ||
    stripped.includes('/') ||
    stripped.includes('@') ||
    stripped.includes('\\') ||
    stripped.includes(':') ||
    IPV4_PATTERN.test(stripped) ||
    SECRET_KEY_PREFIX_PATTERN.test(stripped)
  ) {
    IPV4_PATTERN.lastIndex = 0;
    return null;
  }
  IPV4_PATTERN.lastIndex = 0;
  const truncated = truncateCodePoints(stripped, 64);
  return truncated || null;
}

/** 结果文本：字符串原样；其余 JSON.stringify ?? 'null'（异常按 'null'）。 */
export function externalResultText(result: unknown): string {
  if (typeof result === 'string') return result;
  try {
    const text = JSON.stringify(result);
    return typeof text === 'string' ? text : 'null';
  } catch {
    return 'null';
  }
}

export interface PreTruncatedExternalResult {
  result: unknown;
  originalChars: number;
  truncated: boolean;
  resultChars: number;
}

/** Q-07 预截断（只截一次）：>20000 交付 {clipped:true,text,note} 并标记 truncated。 */
export function preTruncateExternalResult(result: unknown): PreTruncatedExternalResult {
  const normalized = result === undefined ? null : result;
  const text = externalResultText(normalized);
  const originalChars = text.length;
  const truncated = originalChars > EXTERNAL_RESULT_MAX_CHARS;
  const delivered = truncated
    ? {
        clipped: true,
        text: text.slice(0, EXTERNAL_RESULT_MAX_CHARS),
        note: EXTERNAL_RESULT_NOTE,
      }
    : normalized;
  return {
    result: delivered,
    originalChars,
    truncated,
    resultChars: Math.min(originalChars, EXTERNAL_RESULT_CHARS_CAP),
  };
}

/** 递归剔除原型污染键（__proto__/constructor/prototype）；超深（>64）返回 null（失败关闭）。 */
export function stripProtoKeys(value: unknown, depth = 0): unknown {
  if (depth > 64) return null;
  if (Array.isArray(value)) return value.map((item) => stripProtoKeys(item, depth + 1));
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (isProtoKey(key)) continue;
      out[key] = stripProtoKeys(child, depth + 1);
    }
    return out;
  }
  return value;
}

/** 敏感配置字面量集合（Q-03）：完整 URL、host、header/env 名（非空）与值（值 ≥4 才参与）。 */
export function collectConfigLiterals(config: {
  url?: unknown;
  headers?: ReadonlyArray<{ key?: unknown; value?: unknown }>;
  env?: ReadonlyArray<{ key?: unknown; value?: unknown }>;
}): string[] {
  const literals = new Set<string>();
  const add = (value: unknown, minLength: number) => {
    if (typeof value !== 'string' || !value) return;
    if (value.length < minLength) return;
    literals.add(value);
  };
  const url = typeof config?.url === 'string' ? config.url : '';
  add(url, 1);
  if (url) {
    try {
      const parsed = new URL(url);
      add(parsed.host, 1);
      add(parsed.hostname, 1);
    } catch {
      /* 非法 URL 不额外提取 host */
    }
  }
  for (const pair of [...(config?.headers ?? []), ...(config?.env ?? [])]) {
    add(pair?.key, 1);
    add(pair?.value, 4);
  }
  return [...literals].sort((left, right) => right.length - left.length);
}

function replaceAll(text: string, literals: readonly string[]): string {
  let out = text;
  for (const literal of literals) {
    if (!literal || !out.includes(literal)) continue;
    out = out.split(literal).join('[redacted]');
  }
  return out;
}

/**
 * 递归剥离配置字面量（字符串值与键名均替换为 [redacted]）。
 * 返回 ok=false 表示超深（失败关闭，触发 result_blocked）。
 */
export function stripLiteralsDeep(
  value: unknown,
  literals: readonly string[],
  depth = 0,
): { ok: boolean; value: unknown } {
  if (depth > 64) return { ok: false, value: null };
  if (typeof value === 'string') return { ok: true, value: replaceAll(value, literals) };
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      const next = stripLiteralsDeep(item, literals, depth + 1);
      if (!next.ok) return next;
      out.push(next.value);
    }
    return { ok: true, value: out };
  }
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (isProtoKey(key)) continue;
      const safeKey = replaceAll(key, literals);
      const next = stripLiteralsDeep(child, literals, depth + 1);
      if (!next.ok) return next;
      out[safeKey] = next.value;
    }
    return { ok: true, value: out };
  }
  return { ok: true, value };
}

/** 序列化后是否仍残留任一字面量（Q-03 复检；序列化异常视为残留）。 */
export function containsAnyLiteral(value: unknown, literals: readonly string[]): boolean {
  let serialized: string;
  try {
    serialized = JSON.stringify(value) ?? '';
  } catch {
    return true;
  }
  return literals.some((literal) => literal.length > 0 && serialized.includes(literal));
}
