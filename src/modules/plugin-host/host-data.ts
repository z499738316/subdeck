/* L2 宿主 API 数据投影与写操作：aggregates / resources 受控字段与 revision CAS。 */
import { pluginError } from './errors.js';
import type { PlatformDatabase, SqlRow } from '../../types/db.js';

type Dict = Record<string, unknown>;

export interface SafeProjection {
  id: number;
  name: string;
  kind: string;
  enabled: boolean;
  revision: number;
  updatedAt: string;
  [key: string]: unknown;
}

export interface WriteResult<T> {
  value: T;
  revision: number | null;
}

const NAME_MAX = 100;
// eslint-disable-next-line no-control-regex -- 有意拒绝控制字符
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;

function isPlainObject(value: unknown): value is Dict {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function failParams(message: string): never {
  throw pluginError('invalid_params', { message });
}

function parseId(value: unknown): number {
  const id = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(id) || id < 1 || id > Number.MAX_SAFE_INTEGER) failParams('ID 无效');
  return id;
}

function parseRevision(value: unknown): number {
  const revision = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(revision) || revision < 1) failParams('expectedRevision 无效');
  return revision;
}

function parseName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length < 1 ||
    value.length > NAME_MAX ||
    CONTROL_PATTERN.test(value)
  ) {
    failParams('name 格式无效');
  }
  return value;
}

function parseBool(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') failParams(`${field} 必须是布尔值`);
  return value;
}

function rejectUnknown(input: Dict, allowed: readonly string[]): void {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) failParams(`未知字段：${key}`);
  }
}

function rowToAggregate(row: SqlRow): SafeProjection {
  return {
    id: Number(row.id),
    name: String(row.name),
    kind: String(row.kind || 'substore'),
    enabled: Number(row.enabled) === 1,
    revision: Number(row.revision || 1),
    updatedAt: String(row.updated_at || ''),
  };
}

function rowToResource(row: SqlRow): SafeProjection {
  return {
    id: Number(row.id),
    name: String(row.name),
    kind: String(row.kind || ''),
    ruleType: String(row.rule_type || ''),
    format: String(row.format || ''),
    enabled: Number(row.enabled) === 1,
    revision: Number(row.revision || 1),
    updatedAt: String(row.updated_at || ''),
  };
}

export function listAggregates(db: PlatformDatabase): SafeProjection[] {
  return db
    .prepare('SELECT id, name, kind, enabled, revision, updated_at FROM aggregates ORDER BY id ASC')
    .all()
    .map((row) => rowToAggregate(row));
}

export function getAggregate(db: PlatformDatabase, rawId: unknown): SafeProjection {
  const id = parseId(rawId);
  const row = db
    .prepare('SELECT id, name, kind, enabled, revision, updated_at FROM aggregates WHERE id = ?')
    .get(id);
  if (!row) throw pluginError('not_found', { message: '聚合不存在' });
  return rowToAggregate(row);
}

interface AggregatePatch {
  name?: string;
  enabled?: boolean;
}

function parseAggregatePatch(input: unknown, requireAny: boolean): AggregatePatch {
  if (!isPlainObject(input)) failParams('input 必须是对象');
  rejectUnknown(input, ['name', 'enabled']);
  const patch: AggregatePatch = {};
  if (input.name !== undefined) patch.name = parseName(input.name);
  if (input.enabled !== undefined) patch.enabled = parseBool(input.enabled, 'enabled');
  if (requireAny && patch.name === undefined && patch.enabled === undefined) {
    failParams('至少提供一个可更新字段');
  }
  return patch;
}

export function updateAggregate(
  db: PlatformDatabase,
  rawId: unknown,
  input: unknown,
  expectedRevision: unknown,
  now: string,
): WriteResult<SafeProjection> {
  const id = parseId(rawId);
  const revision = parseRevision(expectedRevision);
  const patch = parseAggregatePatch(input, true);
  const row = db
    .prepare('SELECT id, name, kind, enabled, revision, updated_at FROM aggregates WHERE id = ?')
    .get(id);
  if (!row) throw pluginError('not_found', { message: '聚合不存在' });
  const nextName = patch.name ?? String(row.name);
  const nextEnabled = patch.enabled === undefined ? Number(row.enabled) : patch.enabled ? 1 : 0;
  const result = db
    .prepare(
      'UPDATE aggregates SET name = ?, enabled = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?',
    )
    .run(nextName, nextEnabled, now, id, revision);
  if (Number(result.changes) !== 1) {
    throw pluginError('revision_conflict', { message: '数据已被修改，请重试' });
  }
  return { value: getAggregate(db, id), revision: revision + 1 };
}

export function listResources(db: PlatformDatabase, filter: unknown): SafeProjection[] {
  let kind: string | null = null;
  let enabled: boolean | null = null;
  if (filter !== undefined) {
    if (!isPlainObject(filter)) failParams('filter 必须是对象');
    rejectUnknown(filter, ['kind', 'enabled']);
    if (filter.kind !== undefined) {
      if (
        typeof filter.kind !== 'string' ||
        filter.kind.length > 32 ||
        CONTROL_PATTERN.test(filter.kind)
      ) {
        failParams('filter.kind 无效');
      }
      kind = filter.kind;
    }
    if (filter.enabled !== undefined) enabled = parseBool(filter.enabled, 'filter.enabled');
  }
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (kind !== null) {
    where.push('kind = ?');
    params.push(kind);
  }
  if (enabled !== null) {
    where.push('enabled = ?');
    params.push(enabled ? 1 : 0);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT id, name, kind, rule_type, format, enabled, revision, updated_at FROM resources ${clause} ORDER BY id ASC`,
    )
    .all(...params)
    .map((row) => rowToResource(row));
}

export function getResource(db: PlatformDatabase, rawId: unknown): SafeProjection {
  const id = parseId(rawId);
  const row = db
    .prepare(
      'SELECT id, name, kind, rule_type, format, enabled, revision, updated_at FROM resources WHERE id = ?',
    )
    .get(id);
  if (!row) throw pluginError('not_found', { message: '资源不存在' });
  return rowToResource(row);
}
