/**
 * 外部 MCP 工具共享标签与纯函数（Phase 4 批 7，02-ui §5.3/§5.4/§6.2）：
 * 设置面板与运行时间线共用；不 import 页面组件。安全摘要只输出形状/清洗键名/计数，
 * 绝不输出任何值；键名过滤 URL/IP/凭据/原型键/超长，最多 6 键、整串 ≤120 码点。
 */
export const EXTERNAL_SOURCE = 'external-mcp';
export const EXTERNAL_SOURCE_LABEL = '外部 MCP';

const REASON_LABELS: Readonly<Record<string, string>> = {
  agent_disabled: '角色停用',
  server_disabled: '服务器停用',
  transport_unsupported: '传输方式不支持',
  tool_disabled: '工具未启用',
  destructive: '声明可能破坏数据',
  readonly_missing: '未声明只读',
  schema_invalid: '入参结构不支持',
  name_invalid: '工具名称无法映射',
  name_conflict: '工作台工具名冲突',
};

export const EXTERNAL_REASON_LABELS = REASON_LABELS;

export function externalReasonLabel(reason: string | null | undefined): string {
  const key = String(reason ?? '');
  return Object.hasOwn(REASON_LABELS, key) ? REASON_LABELS[key] : '不可授权';
}

export const EXTERNAL_FAILURE_TEXT: Readonly<Record<string, string>> = {
  rate_limited: '外部 MCP 工具调用过于频繁，请稍后再试',
  external_unavailable: '外部 MCP 工具当前不可用',
  external_not_readonly: '该外部 MCP 工具未声明为只读，不能调用',
};

export function externalToolFailureText(
  failure: string | null | undefined,
  hint: string | null | undefined = '',
): string {
  const key = String(failure ?? '');
  if (Object.hasOwn(EXTERNAL_FAILURE_TEXT, key)) return EXTERNAL_FAILURE_TEXT[key];
  return String(hint ?? '');
}

export function isExternalToolName(name: unknown): boolean {
  return typeof name === 'string' && /^ext_[1-9][0-9]*_/.test(name);
}

const CONTROL_INVISIBLE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]/g; // eslint-disable-line no-control-regex -- 剥离 Cc/Cf 不可见字符
const SECRET_PREFIX = /^(?:sk|pk|ghp|glpat|xox[bp])[-_]/i;
const IPV4_SHAPE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_KEYS = 6;

function codePoints(value: string): string[] {
  return Array.from(value);
}

function cleanShapeKey(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw) return null;
  const cleaned = raw.replace(CONTROL_INVISIBLE, '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  if (PROTO_KEYS.has(cleaned)) return null;
  if (
    cleaned.includes('://') ||
    cleaned.includes('/') ||
    cleaned.includes('@') ||
    cleaned.includes('\\') ||
    cleaned.includes(':') ||
    IPV4_SHAPE.test(cleaned) ||
    SECRET_PREFIX.test(cleaned)
  ) {
    return null;
  }
  return codePoints(cleaned).length > 32 ? null : cleaned;
}

function clipCodes(text: string, max: number): string {
  const chars = codePoints(text);
  if (chars.length <= max) return text;
  return `${chars.slice(0, max - 1).join('')}…`;
}

function formatObjectShape(shape: Record<string, unknown>): string {
  const fields = Array.isArray(shape.fields) ? shape.fields : [];
  const safe: string[] = [];
  for (const field of fields) {
    const cleaned = cleanShapeKey(field);
    if (cleaned !== null) safe.push(cleaned);
  }
  const shown = safe.slice(0, MAX_KEYS);
  let text: string;
  if (shown.length === 0) {
    text = `对象 · ${fields.length} 键`;
  } else {
    text = `对象 · 键 ${shown.join('、')}`;
    if (fields.length > shown.length) text += ` 等 ${fields.length} 键`;
  }
  const items = shape.items;
  if (typeof items === 'number' && Number.isInteger(items) && items >= 0) {
    text += ` · 列表 ${items} 项`;
  }
  return text;
}

function formatArrayShape(shape: Record<string, unknown>): string {
  const items = shape.items;
  if (typeof items === 'number' && Number.isInteger(items) && items >= 0) {
    return `数组 · ${items} 项`;
  }
  return '数组';
}

/** 后端 summarizeShape 产出的安全摘要（纯形状/键名/计数，无值）。 */
export function formatExternalShape(shape: unknown): string {
  if (!shape || typeof shape !== 'object' || Array.isArray(shape)) return '结果';
  const record = shape as Record<string, unknown>;
  const kind = record.shape;
  let text: string;
  if (kind === 'object') text = formatObjectShape(record);
  else if (kind === 'array') text = formatArrayShape(record);
  else if (kind === 'string') text = '文本';
  else if (kind === 'number') text = '数字';
  else if (kind === 'boolean') text = '布尔';
  else if (kind === 'undefined') text = '空';
  else text = '结果';
  return clipCodes(text, 120);
}
