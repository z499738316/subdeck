/*
 * 提案域本地行读取（Phase 1 批次 3）：聚合 / 订阅 / 维护窗 / 状态页事件的只读投影与指纹。
 * 只读本地表，不调订阅引擎、不解密（裁决 6 / T14-02）。
 */
import { contentFingerprint, SUBSCRIPTION_FINGERPRINT_FIELDS } from './audit.js';
import { findWindowRow } from '../../b4/maintenance/store.js';
import type { PlatformDatabase } from '../../../types/db.js';

type SqlRow = Record<string, unknown>;

/** 聚合行（本地表；hidden 断言 T12-03 由 guard 完成）。 */
export function aggregateRowOf(db: PlatformDatabase, id: string): SqlRow | null {
  const row = db
    .prepare(
      'SELECT id, name, kind, enabled, hidden, revision, config FROM aggregates WHERE id = ?',
    )
    .get(Number(id)) as SqlRow | undefined;
  return row ?? null;
}

/** 订阅本地登记行（rowid 即对外 id）。 */
export function subscriptionRowOf(db: PlatformDatabase, id: string): SqlRow | null {
  const row = db
    .prepare(
      'SELECT s.rowid AS rowid, s.name, s.enabled, s.updated_at FROM subscription_states s WHERE s.rowid = ?',
    )
    .get(Number(id)) as SqlRow | undefined;
  return row ?? null;
}

export function subscriptionFingerprintOf(row: SqlRow): string {
  const picked: Record<string, unknown> = {};
  for (const field of SUBSCRIPTION_FINGERPRINT_FIELDS) picked[field] = row[field];
  return contentFingerprint(picked);
}

export function windowRowOf(db: PlatformDatabase, id: string): SqlRow | null {
  return findWindowRow(db, Number(id)) as unknown as SqlRow | null;
}

export function statusEventRowOf(db: PlatformDatabase, id: string): SqlRow | null {
  return (
    (db
      .prepare(
        'SELECT id, title, content, severity, scope_type, status, started_at, ended_at FROM status_page_events WHERE id = ?',
      )
      .get(Number(id)) as SqlRow | undefined) ?? null
  );
}
