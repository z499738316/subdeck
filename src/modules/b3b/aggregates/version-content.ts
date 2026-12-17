/*
 * B3b aggregates 配置版本快照内容：白名单结构、共享脱敏、可读文本、摘要与恢复合并。
 * 只依赖纯工具（sha1Text / version-redaction）；不读写数据库、不发起外呼。
 */
import { sha1Text } from '../../b3c/hash.js';
import {
  displayRedactionText,
  isRecord,
  sanitizeVersionValue,
  VERSION_PLACEHOLDER,
} from '../../../shared/version-redaction.js';
import type { RedactionReport } from '../../../shared/version-redaction.js';

export { VERSION_PLACEHOLDER, sanitizeVersionValue };
export const AGGREGATE_VERSION_NOTE =
  '仅保存配置快照；访问密钥、Token 与预算不进入快照。恢复会记录为新版本。';
export const VERSION_TEXT_MAX_CHARS = 20_000;

const PROFILE_YAML_ORDER = ['subscriptions', 'rules', 'groups', 'settings', 'final'];

export type VersionSnapshot = Record<string, unknown>;

export interface SnapshotAggregate {
  kind?: unknown;
  config?: unknown;
  ruleIds?: unknown;
  options?: unknown;
  rulePolicies?: unknown;
}

export interface SnapshotNormalizer {
  normalizeProfileConfig(raw: unknown, options?: unknown): { config: unknown };
}

export { isRecord };

function sanitizeOrdinarySnapshot(
  kind: string,
  raw: unknown,
  report?: RedactionReport,
): VersionSnapshot {
  const source = isRecord(raw) ? raw : {};
  const config = sanitizeVersionValue(
    isRecord(source.config) ? source.config : {},
    report,
  ) as Record<string, unknown>;
  if (kind === 'ai') delete config.budget;
  return {
    config,
    ruleIds: sanitizeVersionValue(Array.isArray(source.ruleIds) ? source.ruleIds : [], report),
    options: sanitizeVersionValue(isRecord(source.options) ? source.options : {}, report),
    rulePolicies: sanitizeVersionValue(
      isRecord(source.rulePolicies) ? source.rulePolicies : {},
      report,
    ),
  };
}

/** 从当前聚合对象生成用于保存/比较的归一化脱敏快照。 */
export function buildAggregateSnapshot(
  content: SnapshotNormalizer,
  aggregate: SnapshotAggregate,
  report?: RedactionReport,
): unknown {
  const kind = String(aggregate.kind || 'substore');
  if (kind === 'profile') {
    const normalized = content.normalizeProfileConfig(aggregate.config || {}, {
      strict: false,
    }).config;
    return sanitizeVersionValue(isRecord(normalized) ? normalized : {}, report);
  }
  return sanitizeOrdinarySnapshot(kind, aggregate, report);
}

/** 读取版本行 config_json 时的脱敏投影（不回写数据库）。 */
export function projectStoredSnapshot(
  kind: string,
  raw: unknown,
  report?: RedactionReport,
): unknown {
  const source = isRecord(raw) ? raw : {};
  if (kind === 'profile') return sanitizeVersionValue(source, report);
  return sanitizeOrdinarySnapshot(kind, source, report);
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
    return out;
  }
  return value;
}

/** 规范化 JSON 文本（键排序，确定性）；用于非 profile 快照与 MCP 快照。 */
export function versionJsonText(value: unknown): string {
  return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

function yamlString(value: string): string {
  const plain =
    value.length > 0 &&
    /^[A-Za-z0-9_一-鿿][A-Za-z0-9_. \-一-鿿]*$/.test(value) &&
    !/^(?:true|false|null|yes|no|on|off|~)$/i.test(value) &&
    !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) &&
    !value.endsWith(' ');
  return plain ? value : JSON.stringify(value);
}

function yamlInline(value: unknown): string | null {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return yamlString(value);
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) return value.length ? null : '[]';
  if (isRecord(value)) return Object.keys(value).length ? null : '{}';
  return 'null';
}

function yamlKeys(record: Record<string, unknown>, order?: string[]): string[] {
  const keys = Object.keys(record);
  if (!order) return keys.sort();
  const ordered = order.filter((key) => Object.hasOwn(record, key));
  return [...ordered, ...keys.filter((key) => !ordered.includes(key)).sort()];
}

function yamlObject(record: Record<string, unknown>, indent: number, order?: string[]): string[] {
  const lines: string[] = [];
  for (const key of yamlKeys(record, order)) {
    const value = record[key];
    if (value === undefined) continue;
    lines.push(...yamlEntry(key, value, indent));
  }
  return lines;
}

function yamlEntry(key: string, value: unknown, indent: number): string[] {
  const pad = ' '.repeat(indent);
  const label = yamlString(key);
  const inline = yamlInline(value);
  if (inline !== null) return [`${pad}${label}: ${inline}`];
  if (Array.isArray(value)) return [`${pad}${label}:`, ...yamlArray(value, indent + 2)];
  return [`${pad}${label}:`, ...yamlObject(value as Record<string, unknown>, indent + 2)];
}

function yamlArray(items: unknown[], indent: number): string[] {
  const pad = ' '.repeat(indent);
  const lines: string[] = [];
  for (const item of items) {
    const inline = yamlInline(item);
    if (inline !== null) {
      lines.push(`${pad}- ${inline}`);
      continue;
    }
    if (Array.isArray(item)) {
      lines.push(`${pad}-`);
      lines.push(...yamlArray(item, indent + 2));
      continue;
    }
    const child = yamlObject(item as Record<string, unknown>, indent + 2);
    if (!child.length) {
      lines.push(`${pad}- {}`);
      continue;
    }
    lines.push(`${pad}- ${child[0].slice(indent + 2)}`);
    lines.push(...child.slice(1));
  }
  return lines;
}

function versionYamlText(value: unknown): string {
  const lines = yamlObject(isRecord(value) ? value : {}, 0, PROFILE_YAML_ORDER);
  return lines.length ? `${lines.join('\n')}\n` : '{}\n';
}

export function versionContentFormat(kind: string): 'json' | 'yaml' {
  return kind === 'profile' ? 'yaml' : 'json';
}

export function renderVersionText(kind: string, snapshot: unknown): string {
  const raw = kind === 'profile' ? versionYamlText(snapshot) : versionJsonText(snapshot);
  return displayRedactionText(raw);
}

export interface VersionTextMeta {
  contentFormat: 'json' | 'yaml';
  text: string;
  contentBytes: number;
  contentHash: string;
}

export function versionTextMeta(kind: string, snapshot: unknown): VersionTextMeta {
  const text = renderVersionText(kind, snapshot);
  return {
    contentFormat: versionContentFormat(kind),
    text,
    contentBytes: Buffer.byteLength(text, 'utf8'),
    contentHash: sha1Text(text),
  };
}

export function truncateVersionText(
  text: string,
  maxChars = VERSION_TEXT_MAX_CHARS,
): { content: string; truncated: boolean } {
  if (text.length <= maxChars) return { content: text, truncated: false };
  let out = '';
  for (const line of text.split('\n')) {
    const addition = out ? `\n${line}` : line;
    if (out.length + addition.length > maxChars) {
      if (!out) return { content: text.slice(0, maxChars), truncated: true };
      break;
    }
    out += addition;
  }
  return { content: out, truncated: true };
}

function stableValue(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function summarizeProfileSnapshot(previous: unknown, next: unknown): VersionSnapshot {
  const before = isRecord(previous) ? previous : {};
  const after = isRecord(next) ? next : {};
  const changed = ['subscriptions', 'rules', 'groups', 'settings', 'final'].filter(
    (key) => stableValue(before[key]) !== stableValue(after[key]),
  );
  return {
    subscriptions: Array.isArray(after.subscriptions) ? after.subscriptions.length : 0,
    rules: Array.isArray(after.rules) ? after.rules.length : 0,
    groups: Array.isArray(after.groups) ? after.groups.length : 0,
    changed,
  };
}

/** summary 只含计数与变更字段名；不包含任何字段原值。 */
export function summarizeAggregateVersion(
  kind: string,
  previous: unknown,
  next: unknown,
): VersionSnapshot {
  if (kind === 'profile') return summarizeProfileSnapshot(previous, next);
  const before = isRecord(previous) ? previous : {};
  const after = isRecord(next) ? next : {};
  const changed = ['config', 'ruleIds', 'options', 'rulePolicies'].filter(
    (key) => stableValue(before[key]) !== stableValue(after[key]),
  );
  return { changed };
}
