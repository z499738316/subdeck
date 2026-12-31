/**
 * 回滚提案结构识别与类型化投影（Phase 4 批 1，02-ui §4.2 / §4.6）：
 * - 只按 `diff` 结构特征识别（键 ROLLBACK_DIFF_KEY + 类型守卫），不按标题/工具名模糊匹配；
 * - 结构不符返回 null，调用方回退通用渲染且不抛错；
 * - 前端只消费已脱敏投影（后端完成 URL/IPv4 归零与敏感复扫），不生成链接、不解析 HTML。
 */
export const ROLLBACK_DIFF_KEY = 'rollback';
/** 与后端 domain-config-shared.ts 保持同键名（fields 元素键避开复扫词根 key）。 */
export const ROLLBACK_FIELD_KEY = 'field';

export interface RollbackLine {
  type: 'add' | 'del';
  text: string;
  sensitive: boolean;
}

export interface RollbackField {
  field: string;
  label: string;
  fromBytes: number;
  toBytes: number;
}

export interface RollbackImpactCounts {
  aggregates: number;
  publicLinks: number;
  hiddenLinks: number;
  cacheEntries: number;
  boundTokens: number;
  aiMappings: number;
  subscriptions: number;
  truncated: boolean;
}

export interface RollbackImpactAggregate {
  id: number;
  name: string;
  kind: string;
  hidden: boolean;
  note: string;
}

export interface RollbackView {
  objectType: 'resource' | 'aggregate';
  objectKind: string;
  fromVersionNo: number;
  toVersionNo: number;
  targetSavedAt: number;
  currentRecorded: boolean;
  counts: {
    added: number;
    removed: number;
    changedFields: number;
    fromBytes: number;
    toBytes: number;
    truncated: boolean;
    redacted: boolean;
  };
  lines: RollbackLine[];
  fields: RollbackField[];
  impactCounts: RollbackImpactCounts;
  impactAggregates: RollbackImpactAggregate[];
  notes: string[];
}

export const ROLLBACK_LINE_LIMIT = 200;
export const ROLLBACK_IMPACT_LIMIT = 20;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonNegNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function positiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : null;
}

function stringOrEmpty(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function parseRollbackMeta(value: unknown): RollbackView | null {
  if (!isRecord(value)) return null;
  const objectType = value.objectType;
  if (objectType !== 'resource' && objectType !== 'aggregate') return null;
  const fromVersionNo = positiveInt(value.fromVersionNo);
  const toVersionNo = positiveInt(value.toVersionNo);
  const targetSavedAt = nonNegNumber(value.targetSavedAt) ?? 0;
  if (fromVersionNo === null || toVersionNo === null) return null;
  if (typeof value.currentRecorded !== 'boolean') return null;
  return {
    objectType,
    objectKind: stringOrEmpty(value.objectKind),
    fromVersionNo,
    toVersionNo,
    targetSavedAt,
    currentRecorded: value.currentRecorded,
    counts: {
      added: 0,
      removed: 0,
      changedFields: 0,
      fromBytes: 0,
      toBytes: 0,
      truncated: false,
      redacted: false,
    },
    lines: [],
    fields: [],
    impactCounts: {
      aggregates: 0,
      publicLinks: 0,
      hiddenLinks: 0,
      cacheEntries: 0,
      boundTokens: 0,
      aiMappings: 0,
      subscriptions: 0,
      truncated: false,
    },
    impactAggregates: [],
    notes: [],
  };
}

function parseCounts(value: unknown): RollbackView['counts'] | null {
  if (!isRecord(value)) return null;
  const added = nonNegNumber(value.added);
  const removed = nonNegNumber(value.removed);
  const changedFields = nonNegNumber(value.changedFields);
  const fromBytes = nonNegNumber(value.fromBytes);
  const toBytes = nonNegNumber(value.toBytes);
  if ([added, removed, changedFields, fromBytes, toBytes].some((item) => item === null))
    return null;
  if (typeof value.truncated !== 'boolean' || typeof value.redacted !== 'boolean') return null;
  return {
    added: added as number,
    removed: removed as number,
    changedFields: changedFields as number,
    fromBytes: fromBytes as number,
    toBytes: toBytes as number,
    truncated: value.truncated,
    redacted: value.redacted,
  };
}

function parseLines(value: unknown): RollbackLine[] | null {
  if (!Array.isArray(value)) return null;
  const out: RollbackLine[] = [];
  for (const item of value.slice(0, ROLLBACK_LINE_LIMIT)) {
    if (!isRecord(item)) return null;
    if (item.type !== 'add' && item.type !== 'del') return null;
    if (typeof item.text !== 'string') return null;
    out.push({ type: item.type, text: item.text, sensitive: item.sensitive === true });
  }
  return out;
}

function parseFields(value: unknown): RollbackField[] | null {
  if (!Array.isArray(value)) return null;
  const out: RollbackField[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    const fromBytes = nonNegNumber(item.fromBytes);
    const toBytes = nonNegNumber(item.toBytes);
    if (typeof item[ROLLBACK_FIELD_KEY] !== 'string' || typeof item.label !== 'string') return null;
    if (fromBytes === null || toBytes === null) return null;
    out.push({
      field: item[ROLLBACK_FIELD_KEY] as string,
      label: item.label,
      fromBytes,
      toBytes,
    });
  }
  return out;
}

function parseImpactCounts(value: unknown): RollbackImpactCounts | null {
  if (!isRecord(value)) return null;
  const keys = [
    'aggregates',
    'publicLinks',
    'hiddenLinks',
    'cacheEntries',
    'boundTokens',
    'aiMappings',
    'subscriptions',
  ] as const;
  const out: Record<string, number | boolean> = {};
  for (const key of keys) {
    const parsed = nonNegNumber(value[key]);
    if (parsed === null) return null;
    out[key] = parsed;
  }
  if (typeof value.truncated !== 'boolean') return null;
  out.truncated = value.truncated;
  return out as unknown as RollbackImpactCounts;
}

function parseImpactAggregates(value: unknown): RollbackImpactAggregate[] | null {
  if (!Array.isArray(value)) return null;
  const out: RollbackImpactAggregate[] = [];
  for (const item of value.slice(0, ROLLBACK_IMPACT_LIMIT)) {
    if (!isRecord(item)) return null;
    const id = nonNegNumber(item.id);
    if (id === null) return null;
    out.push({
      id,
      name: stringOrEmpty(item.name),
      kind: stringOrEmpty(item.kind),
      hidden: item.hidden === true,
      note: stringOrEmpty(item.note),
    });
  }
  return out;
}

function parseNotes(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter((item): item is string => typeof item === 'string').slice(0, 5);
}

/** diff 结构 → 类型化回滚视图；任一形状不符返回 null（回退通用渲染）。 */
export function rollbackViewOf(proposal: { diff?: unknown }): RollbackView | null {
  const diff = proposal?.diff;
  if (!isRecord(diff) || !Object.hasOwn(diff, ROLLBACK_DIFF_KEY)) return null;
  const base = parseRollbackMeta(diff[ROLLBACK_DIFF_KEY]);
  if (base === null) return null;
  const counts = parseCounts(diff.counts);
  const lines = parseLines(diff.lines);
  const fields = parseFields(diff.fields);
  const impactCounts = parseImpactCounts(diff.impactCounts);
  const impactAggregates = parseImpactAggregates(diff.impactAggregates);
  const notes = parseNotes(diff.notes);
  if (!counts || !lines || !fields || !impactCounts || !impactAggregates || !notes) return null;
  return { ...base, counts, lines, fields, impactCounts, impactAggregates, notes };
}

export function isRollback(proposal: { diff?: unknown }): boolean {
  return rollbackViewOf(proposal) !== null;
}
