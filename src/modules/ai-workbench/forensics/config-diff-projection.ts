/*
 * 版本对比投影（Phase 4 批 1，R-04 / R-06 / R-11）：
 * 供 diff_config_version 与回滚 dryRun 复用；资源只保留 add/del 行与
 * behavior/format 字段，聚合只保留字段类别与前后字节数；所有字符串经
 * 控制字符剥离与长度封顶（URL/IPv4 归零由模板层执行）。
 */
import { stripControlChars } from '../../../shared/version-redaction.js';
import { projectStoredSnapshot } from '../../b3b/aggregates/version-content.js';

export const MAX_LINES = 200;
export const MAX_LINE_CHARS = 200;
const RESOURCE_FIELD_KEYS: readonly string[] = Object.freeze(['behavior', 'format']);
const AGGREGATE_FIELD_LABELS: Readonly<Record<string, string>> = Object.freeze({
  subscriptions: '订阅成员',
  rules: '规则引用',
  groups: '代理组',
  settings: '设置',
  final: '兜底策略',
  config: '配置',
  ruleIds: '规则成员',
  options: '选项',
  rulePolicies: '规则策略',
});

export function cleanText(value: unknown, max: number): string {
  const points = Array.from(stripControlChars(String(value ?? '')));
  return points.length > max ? points.slice(0, max).join('') : points.join('');
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
}

export function byteLengthOf(value: unknown): number {
  return Buffer.byteLength(canonicalJson(value ?? null), 'utf8');
}

export interface RawDiffLine {
  type?: unknown;
  text?: unknown;
  sensitive?: unknown;
}

export interface RawDiffField {
  key?: unknown;
  label?: unknown;
  oldValue?: unknown;
  newValue?: unknown;
  redacted?: unknown;
}

export interface ProjectedLine {
  type: string;
  text: string;
  sensitive: boolean;
}

export interface ProjectedField {
  field: string;
  label: string;
  fromBytes: number;
  toBytes: number;
}

export function projectResourceLines(raw: unknown): {
  lines: ProjectedLine[];
  truncated: boolean;
  sensitive: boolean;
} {
  const source = Array.isArray(raw) ? (raw as RawDiffLine[]) : [];
  const changed = source.filter((line) => line.type === 'add' || line.type === 'del');
  const lines = changed.slice(0, MAX_LINES).map((line) => ({
    type: line.type === 'add' ? 'add' : 'del',
    text: cleanText(line.text, MAX_LINE_CHARS),
    sensitive: line.sensitive === true,
  }));
  return {
    lines,
    truncated: changed.length > MAX_LINES,
    sensitive: changed.some((line) => line.sensitive === true),
  };
}

export function projectResourceFields(raw: unknown): ProjectedField[] {
  const source = Array.isArray(raw) ? (raw as RawDiffField[]) : [];
  const out: ProjectedField[] = [];
  for (const field of source) {
    const key = String(field.key ?? '');
    if (!RESOURCE_FIELD_KEYS.includes(key)) continue;
    out.push({
      field: key,
      label: cleanText(field.label ?? key, 40),
      fromBytes: byteLengthOf(field.oldValue),
      toBytes: byteLengthOf(field.newValue),
    });
  }
  return out;
}

function aggregateFieldKeys(kind: string): readonly string[] {
  return kind === 'profile'
    ? ['subscriptions', 'rules', 'groups', 'settings', 'final']
    : ['config', 'ruleIds', 'options', 'rulePolicies'];
}

export function aggregateFields(
  kind: string,
  fromSnapshot: Record<string, unknown>,
  toSnapshot: Record<string, unknown>,
): ProjectedField[] {
  const fields: ProjectedField[] = [];
  for (const key of aggregateFieldKeys(kind)) {
    const before = fromSnapshot[key] ?? null;
    const after = toSnapshot[key] ?? null;
    if (canonicalJson(before) === canonicalJson(after)) continue;
    fields.push({
      field: key,
      label: AGGREGATE_FIELD_LABELS[key] ?? key,
      fromBytes: byteLengthOf(before),
      toBytes: byteLengthOf(after),
    });
  }
  return fields;
}

/** 供回滚 dryRun 复用：资源差异投影（仅 add/del 行 + behavior/format 字段）。 */
export function resourceDiffProjection(raw: unknown): {
  lines: ProjectedLine[];
  fields: ProjectedField[];
  truncated: boolean;
  redacted: boolean;
  added: number;
  removed: number;
  changedFields: number;
} {
  const diff = (raw ?? {}) as Record<string, unknown>;
  const projected = projectResourceLines(diff.lines);
  const fields = projectResourceFields(diff.fields);
  const countsRaw = (diff.counts ?? {}) as Record<string, unknown>;
  const redactionRaw = (diff.redaction ?? {}) as Record<string, unknown>;
  const identical = diff.identical === true;
  return {
    lines: identical ? [] : projected.lines,
    fields: identical ? [] : fields,
    truncated: identical ? false : diff.truncated === true || projected.truncated,
    redacted:
      !identical &&
      (redactionRaw.applied === true ||
        projected.sensitive ||
        (Array.isArray(diff.fields) &&
          (diff.fields as RawDiffField[]).some((field) => field.redacted === true))),
    added: identical ? 0 : Number(countsRaw.addedLines) || 0,
    removed: identical ? 0 : Number(countsRaw.removedLines) || 0,
    changedFields: identical ? 0 : fields.length,
  };
}

/** 供回滚 dryRun 复用：聚合字段类别差异（当前 → 目标）。 */
export function aggregateDiffProjection(
  kind: string,
  fromRaw: Record<string, unknown>,
  toRaw: Record<string, unknown>,
): { fields: ProjectedField[]; changedFields: number } {
  const fromSnapshot = projectStoredSnapshot(kind, fromRaw) as Record<string, unknown>;
  const toSnapshot = projectStoredSnapshot(kind, toRaw) as Record<string, unknown>;
  const fields = aggregateFields(kind, fromSnapshot, toSnapshot);
  return { fields, changedFields: fields.length };
}

export { cleanText as cleanDiffText };
