/* B3c 3.0 baseline 只读/派生表访问（注入 db，不 import 旧 src/db.js）。 */
import { aiView } from '../b3b/service.js';
import type { PlatformDatabase, SqlRow } from '../../types/db.js';
import type { ResourceRow } from '../b3b/resources/repository.js';

/** resources 行（SQL 行 → 本地行接口，仅在查询边界断言；列以 b3b ResourceRow 为准）。 */
export interface B3cResourceRow extends ResourceRow {
  id: number;
  name: string;
  kind: string;
  content: string | null;
  enabled: number;
  source_url: string | null;
}

/** 资源行 → 体检域最小视图（运行期形状不变，不新增列）。 */
export interface B3cResourceView {
  id: number;
  name: string;
  kind: string;
  content: string;
  enabled: boolean;
  sourceUrl: string;
  ai: ReturnType<typeof aiView>;
}

interface SettingsRow extends SqlRow {
  value: string | null;
}

interface SubscriptionStateRow extends SqlRow {
  name: string;
  enabled: number;
}

/** 设置读取：与旧 getSetting 语义一致（缺失返回 fallback）。 */
export function getSetting(db: PlatformDatabase, key: unknown, fallback: unknown = ''): unknown {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(String(key)) as
    SettingsRow | undefined;
  return row ? row.value : fallback;
}

/** 资源行（含 content），按 kind 升序；merged_into 非空的行不参与。 */
export function listResourceRowsByKind(db: PlatformDatabase, kind: unknown): B3cResourceRow[] {
  return db
    .prepare('SELECT * FROM resources WHERE kind = ? AND merged_into IS NULL ORDER BY id ASC')
    .all(String(kind)) as B3cResourceRow[];
}

export function findResourceRowById(db: PlatformDatabase, id: unknown): B3cResourceRow | null {
  return (
    (db.prepare('SELECT * FROM resources WHERE id = ?').get(Number(id)) as
      B3cResourceRow | undefined) || null
  );
}

/** 资源行 → 体检域最小视图；AI 字段由 b3b 纯视图投影。 */
export function toResourceView(
  row: B3cResourceRow,
  options?: { hasKey?: boolean },
): B3cResourceView;
export function toResourceView(
  row: B3cResourceRow | null | undefined,
  options?: { hasKey?: boolean },
): B3cResourceView | null;
export function toResourceView(
  row: B3cResourceRow | null | undefined,
  { hasKey = false }: { hasKey?: boolean } = {},
): B3cResourceView | null {
  if (!row) return null;
  return {
    id: Number(row.id),
    name: row.name,
    kind: row.kind,
    content: String(row.content ?? ''),
    enabled: Boolean(row.enabled),
    sourceUrl: row.source_url || '',
    ai: aiView(row, { hasKey }),
  };
}

export function listResourcesByKind(db: PlatformDatabase, kind: unknown): B3cResourceView[] {
  return listResourceRowsByKind(db, kind).map((row) => toResourceView(row));
}

export function findResourceById(db: PlatformDatabase, id: unknown): B3cResourceView | null {
  return toResourceView(findResourceRowById(db, id));
}

/** subscription_states：3.0 本地启停（只读）。 */
export function readSubscriptionStates(db: PlatformDatabase): Map<string, boolean> {
  const map = new Map();
  for (const row of db
    .prepare('SELECT name, enabled FROM subscription_states')
    .all() as SubscriptionStateRow[]) {
    map.set(String(row.name), row.enabled !== 0);
  }
  return map;
}
