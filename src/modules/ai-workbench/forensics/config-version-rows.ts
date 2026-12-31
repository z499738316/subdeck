/*
 * 版本号 → 版本行主键解析（Phase 4 批 1，R-04）：
 * - 必须在同一条 SQL 里带对象归属列（resource_id / aggregate_id）与 version_no，
 *   不得把模型给的 versionNo 直接当作行 id 使用；
 * - diff、回滚 dryRun、回滚执行三处共用本文件的同一解析函数。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { parsePositiveInt } from '../../../shared/number.js';
import { stripControlChars } from '../../../shared/version-redaction.js';

export interface ResourceVersionRef {
  id: number;
  versionNo: number;
  createdAt: string;
  actor: string;
  source: string;
  contentBytes: number;
  contentHash: string;
}

export interface AggregateVersionRef extends ResourceVersionRef {
  rawConfigJson: string;
}

function parseVersionNo(value: unknown): number | null {
  const parsed = parsePositiveInt(value);
  return parsed !== null && parsed >= 1 ? parsed : null;
}

function clean(value: unknown, max = 80): string {
  const points = Array.from(
    stripControlChars(String(value ?? ''))
      .replace(/\s+/g, ' ')
      .trim(),
  );
  return points.length > max ? points.slice(0, max).join('') : points.join('');
}

/** 资源版本行解析：`WHERE resource_id = ? AND version_no = ?` 同一条 SQL。 */
export function resolveResourceVersionRow(
  db: PlatformDatabase,
  resourceId: number,
  versionNo: unknown,
): ResourceVersionRef | null {
  const parsed = parseVersionNo(versionNo);
  if (parsed === null) return null;
  const row = db
    .prepare(
      `SELECT id, version_no, created_at, actor, source, content_bytes, content_hash
         FROM resource_versions WHERE resource_id = ? AND version_no = ?`,
    )
    .get(resourceId, parsed) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: Number(row.id) || 0,
    versionNo: Number(row.version_no) || 0,
    createdAt: clean(row.created_at, 40),
    actor: clean(row.actor, 80),
    source: clean(row.source, 40),
    contentBytes: Number(row.content_bytes) || 0,
    contentHash: String(row.content_hash ?? ''),
  };
}

/** 聚合版本行解析：`WHERE aggregate_id = ? AND version_no = ?` 同一条 SQL。 */
export function resolveAggregateVersionRow(
  db: PlatformDatabase,
  aggregateId: number,
  versionNo: unknown,
): AggregateVersionRef | null {
  const parsed = parseVersionNo(versionNo);
  if (parsed === null) return null;
  const row = db
    .prepare(
      `SELECT id, version_no, created_at, actor, source, content_bytes, content_hash, config_json
         FROM aggregate_versions WHERE aggregate_id = ? AND version_no = ?`,
    )
    .get(aggregateId, parsed) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: Number(row.id) || 0,
    versionNo: Number(row.version_no) || 0,
    createdAt: clean(row.created_at, 40),
    actor: clean(row.actor, 80),
    source: clean(row.source, 40),
    contentBytes: Number(row.content_bytes) || 0,
    contentHash: String(row.content_hash ?? ''),
    rawConfigJson: String(row.config_json ?? '{}'),
  };
}
