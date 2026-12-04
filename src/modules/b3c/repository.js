/* B3c 3.0 baseline 只读/派生表访问（注入 db，不 import 旧 src/db.js）。 */
import { aiView } from '../b3b/service.js';

/** 设置读取：与旧 getSetting 语义一致（缺失返回 fallback）。 */
export function getSetting(db, key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(String(key));
  return row ? row.value : fallback;
}

/** 资源行（含 content），按 kind 升序；merged_into 非空的行不参与。 */
export function listResourceRowsByKind(db, kind) {
  return db
    .prepare('SELECT * FROM resources WHERE kind = ? AND merged_into IS NULL ORDER BY id ASC')
    .all(String(kind));
}

export function findResourceRowById(db, id) {
  return db.prepare('SELECT * FROM resources WHERE id = ?').get(Number(id)) || null;
}

/** 资源行 → 体检域最小视图；AI 字段由 b3b 纯视图投影。 */
export function toResourceView(row, { hasKey = false } = {}) {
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

export function listResourcesByKind(db, kind) {
  return listResourceRowsByKind(db, kind).map((row) => toResourceView(row));
}

export function findResourceById(db, id) {
  return toResourceView(findResourceRowById(db, id));
}

/** subscription_states：3.0 本地启停（只读）。 */
export function readSubscriptionStates(db) {
  const map = new Map();
  for (const row of db.prepare('SELECT name, enabled FROM subscription_states').all()) {
    map.set(String(row.name), row.enabled !== 0);
  }
  return map;
}

/** 3.0 审计写入（B1 audit_logs 结构）；不写 URL/密钥。 */
export function insertAuditLog(db, entry) {
  db.prepare(
    `INSERT INTO audit_logs
       (action, target_type, target_id, target_name, detail, username, ip, user_agent,
        request_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    String(entry.action || ''),
    String(entry.targetType || ''),
    entry.targetId === undefined ? null : entry.targetId,
    String(entry.targetName || ''),
    JSON.stringify(entry.detail || {}),
    String(entry.username || ''),
    String(entry.ip || ''),
    String(entry.userAgent || ''),
    String(entry.requestId || ''),
    new Date().toISOString(),
  );
}
