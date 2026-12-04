/* 订阅体检 DB 行（注入 3.0 db；SQL 与旧实现一致，只写 subscription_checks）。 */
const HISTORY_LIMIT = 100;
const HISTORY_DAYS = 90;

export function rowToCheck(row, statusLabel, errorKindLabel) {
  if (!row) return null;
  return {
    id: Number(row.id),
    name: row.subscription_name,
    displayName: row.display_name,
    trigger: row.trigger,
    status: row.status,
    statusLabel: statusLabel(row.status),
    httpStatus: Number(row.http_status),
    ttfbMs: Number(row.ttfb_ms),
    errorKind: row.error_kind,
    errorLabel: errorKindLabel(row.error_kind),
    errorCode: row.error_code || '',
    host: row.host,
    contentType: row.content_type,
    upload: row.upload === null ? null : Number(row.upload),
    download: row.download === null ? null : Number(row.download),
    total: row.total === null ? null : Number(row.total),
    expire: row.expire === null ? null : Number(row.expire),
    userinfoPresent: Boolean(row.userinfo_present),
    noFlow: Boolean(row.no_flow),
    configSignature: row.config_signature,
    checkedAt: row.checked_at,
  };
}

function pruneHistory(db, name, now) {
  const cutoff = new Date(now - HISTORY_DAYS * 86400_000).toISOString();
  db.prepare(
    `DELETE FROM subscription_checks
      WHERE subscription_name = ?
        AND id NOT IN (
          SELECT id FROM subscription_checks
           WHERE subscription_name = ? ORDER BY id DESC LIMIT ?
        )`,
  ).run(String(name), String(name), HISTORY_LIMIT);
  db.prepare(
    `DELETE FROM subscription_checks
      WHERE subscription_name = ?
        AND checked_at < ?
        AND id <> (
          SELECT id FROM subscription_checks
           WHERE subscription_name = ? ORDER BY id DESC LIMIT 1
        )`,
  ).run(String(name), cutoff, String(name));
}

export function insertCheckRow(db, result, { now = Date.now() } = {}) {
  const at = new Date(now).toISOString();
  const info = db
    .prepare(
      `INSERT INTO subscription_checks
        (subscription_name, display_name, trigger, status, http_status, ttfb_ms,
         error_kind, error_code, host, content_type, upload, download, total, expire,
         userinfo_present, no_flow, config_signature, checked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      result.name,
      result.displayName,
      result.trigger,
      result.status,
      Number(result.httpStatus) || 0,
      Number(result.ttfbMs) || 0,
      result.errorKind,
      result.errorCode || '',
      result.host,
      result.contentType,
      result.userinfo.upload,
      result.userinfo.download,
      result.userinfo.total,
      result.userinfo.expire,
      result.userinfo.userinfoPresent ? 1 : 0,
      result.noFlow ? 1 : 0,
      result.signature,
      at,
      at,
    );
  pruneHistory(db, result.name, now);
  return Number(info.lastInsertRowid);
}

export function latestRow(db, name) {
  return (
    db
      .prepare(
        'SELECT * FROM subscription_checks WHERE subscription_name = ? ORDER BY id DESC LIMIT 1',
      )
      .get(String(name)) || null
  );
}

export function latestOkRow(db, name) {
  return (
    db
      .prepare(
        `SELECT * FROM subscription_checks
          WHERE subscription_name = ? AND status = 'ok'
          ORDER BY id DESC LIMIT 1`,
      )
      .get(String(name)) || null
  );
}

export function recentOkRows(db, name, limit = 10) {
  return db
    .prepare(
      `SELECT ttfb_ms FROM subscription_checks
        WHERE subscription_name = ? AND status = 'ok'
        ORDER BY id DESC LIMIT ?`,
    )
    .all(String(name), limit);
}

export function latestRowsByName(db) {
  return db
    .prepare(
      `SELECT c.* FROM subscription_checks c
        JOIN (
          SELECT subscription_name, MAX(id) AS max_id
            FROM subscription_checks
           GROUP BY subscription_name
        ) latest ON latest.max_id = c.id
       ORDER BY c.subscription_name COLLATE NOCASE ASC`,
    )
    .all();
}

export function latestOkRowsByName(db) {
  const rows = db
    .prepare(
      `SELECT c.* FROM subscription_checks c
        JOIN (
          SELECT subscription_name, MAX(id) AS max_id
            FROM subscription_checks
           WHERE status = 'ok'
           GROUP BY subscription_name
        ) latest ON latest.max_id = c.id`,
    )
    .all();
  return new Map(rows.map((row) => [row.subscription_name, row]));
}

export function latestAnyCheckAt(db) {
  const row = db
    .prepare('SELECT checked_at FROM subscription_checks ORDER BY id DESC LIMIT 1')
    .get();
  return row?.checked_at || '';
}

export function recentCheckRows(db, name, limit = 10) {
  return db
    .prepare(
      `SELECT * FROM subscription_checks
        WHERE subscription_name = ?
        ORDER BY id DESC LIMIT ?`,
    )
    .all(String(name), limit)
    .slice(0, limit);
}
