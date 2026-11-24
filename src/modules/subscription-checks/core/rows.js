/**
 * 订阅体检 DB 行读写与查询（S6-4 自 src/subscription-checks.js 原样移出，
 * owner=src/subscription-checks.js）。
 *
 * 只经 createSubscriptionRows(deps) 注入 nowIso/statusLabel/errorKindLabel/HISTORY_LIMIT/
 * HISTORY_DAYS；db 直接用 ../../../db.js 单例（同 run/*.js 先例）。INSERT 列序/占位符、
 * 两条 DELETE 保留策略与全部 SELECT 原样，语义不变。
 */
import { db } from '../../../db.js';

let nowIso;
let statusLabel;
let errorKindLabel;
let HISTORY_LIMIT;
let HISTORY_DAYS;

export function createSubscriptionRows(deps) {
  ({ nowIso, statusLabel, errorKindLabel, HISTORY_LIMIT, HISTORY_DAYS } = deps);
  return {
    insertCheckRow,
    rowToCheck,
    latestRow,
    latestOkRow,
    recentOkRows,
    latestManualCheckAt,
    latestUserManualCheckAt,
    latestRowsByName,
    latestOkRowsByName,
    latestAnyCheckAt,
    recentCheckRows,
  };
}

function insertCheckRow({
  name,
  displayName,
  trigger,
  status,
  httpStatus,
  ttfbMs,
  errorKind,
  errorCode,
  host,
  contentType,
  userinfo,
  noFlow,
  signature,
}) {
  const at = nowIso();
  const info = db
    .prepare(
      `INSERT INTO subscription_checks
        (subscription_name, display_name, trigger, status, http_status, ttfb_ms,
         error_kind, error_code, host, content_type, upload, download, total, expire,
         userinfo_present, no_flow, config_signature, checked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      name,
      displayName,
      trigger,
      status,
      Number(httpStatus) || 0,
      Number(ttfbMs) || 0,
      errorKind,
      errorCode || '',
      host,
      contentType,
      userinfo.upload,
      userinfo.download,
      userinfo.total,
      userinfo.expire,
      userinfo.userinfoPresent ? 1 : 0,
      noFlow ? 1 : 0,
      signature,
      at,
      at,
    );
  pruneHistory(name);
  return Number(info.lastInsertRowid);
}

function rowToCheck(row) {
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

function latestRow(name) {
  return (
    db
      .prepare(
        'SELECT * FROM subscription_checks WHERE subscription_name = ? ORDER BY id DESC LIMIT 1',
      )
      .get(String(name)) || null
  );
}

function latestOkRow(name) {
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

function recentOkRows(name, limit = 10) {
  return db
    .prepare(
      `SELECT ttfb_ms FROM subscription_checks
        WHERE subscription_name = ? AND status = 'ok'
        ORDER BY id DESC LIMIT ?`,
    )
    .all(String(name), limit);
}

function pruneHistory(name) {
  const cutoff = new Date(Date.now() - HISTORY_DAYS * 86400_000).toISOString();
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

function latestManualCheckAt(name) {
  const row = db
    .prepare(
      `SELECT checked_at FROM subscription_checks
        WHERE subscription_name = ? AND trigger IN ('manual', 'all')
        ORDER BY id DESC LIMIT 1`,
    )
    .get(String(name));
  return row ? row.checked_at : '';
}

function latestUserManualCheckAt(name) {
  const row = db
    .prepare(
      `SELECT checked_at FROM subscription_checks
        WHERE subscription_name = ? AND trigger = 'manual'
        ORDER BY id DESC LIMIT 1`,
    )
    .get(String(name));
  return row ? row.checked_at : '';
}

function latestRowsByName() {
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

function latestOkRowsByName() {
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

function latestAnyCheckAt() {
  const row = db
    .prepare('SELECT checked_at FROM subscription_checks ORDER BY id DESC LIMIT 1')
    .get();
  return row?.checked_at || '';
}

function recentCheckRows(name, limit = 10) {
  return db
    .prepare(
      `SELECT * FROM subscription_checks
        WHERE subscription_name = ?
        ORDER BY id DESC LIMIT 10`,
    )
    .all(String(name))
    .slice(0, limit);
}
