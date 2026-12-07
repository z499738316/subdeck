/* 书源体检行/健康查询（注入 db；只存 hash/host/状态/指标，不存 URL/正文）。 */
import { BOOK_SOURCE_EXPIRE_DAYS } from './constants.js';
import { hashOf } from './universe.js';

export function rowToCheck(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    runId: row.run_id || '',
    hash: row.source_hash,
    name: row.source_name || '',
    group: row.source_group || '',
    host: row.host || '',
    l2Host: row.l2_host || '',
    status: row.status,
    reasonCode: row.reason_code || '',
    reasonLabel: '',
    stage: row.stage || '',
    probeLevel: row.probe_level || 'site',
    httpStatusL1: Number(row.http_status_l1) || 0,
    httpStatusL2: Number(row.http_status_l2) || 0,
    attemptsL1: Number(row.attempts_l1) || 0,
    attemptsL2: Number(row.attempts_l2) || 0,
    redirects: Number(row.redirects) || 0,
    elapsedMs: Number(row.elapsed_ms) || 0,
    bodyBytes: Number(row.body_bytes) || 0,
    truncated: Boolean(row.truncated),
    trigger: row.trigger || '',
    checkedAt: row.checked_at,
  };
}

export function insertCheckRow(db, result, { now = Date.now() } = {}) {
  const at = new Date(now).toISOString();
  const info = db
    .prepare(
      `INSERT INTO book_source_checks
        (run_id, source_hash, source_name, source_group, host, l2_host, status,
         reason_code, stage, probe_level, http_status_l1, http_status_l2,
         attempts_l1, attempts_l2, redirects, elapsed_ms, body_bytes, truncated,
         trigger, checked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      result.runId || '',
      result.hash,
      result.name || '',
      result.group || '',
      result.host || '',
      result.l2Host || '',
      result.status,
      result.reasonCode || '',
      result.stage || '',
      result.probeLevel || 'site',
      Number(result.httpStatusL1) || 0,
      Number(result.httpStatusL2) || 0,
      Number(result.attemptsL1) || 0,
      Number(result.attemptsL2) || 0,
      Number(result.redirects) || 0,
      Number(result.elapsedMs) || 0,
      Number(result.bodyBytes) || 0,
      result.truncated ? 1 : 0,
      result.trigger || 'batch',
      at,
      at,
    );
  return Number(info.lastInsertRowid);
}

export function latestRows(db) {
  return db
    .prepare(
      `SELECT c.* FROM book_source_checks c
       JOIN (SELECT source_hash, MAX(id) AS id FROM book_source_checks GROUP BY source_hash) m
         ON m.id = c.id`,
    )
    .all();
}

export function latestSingleRows(db) {
  return db
    .prepare(
      `SELECT c.* FROM book_source_checks c
       JOIN (
         SELECT source_hash, MAX(id) AS id FROM book_source_checks
         WHERE trigger = 'single' GROUP BY source_hash
       ) m ON m.id = c.id`,
    )
    .all();
}

export function rowIsExpired(row, now = Date.now()) {
  const at = Date.parse(row?.checked_at || '');
  if (!Number.isFinite(at)) return false;
  return now - at > BOOK_SOURCE_EXPIRE_DAYS * 24 * 3600 * 1000;
}

export function healthMap(db, now = Date.now()) {
  const map = new Map();
  for (const row of latestRows(db)) {
    map.set(row.source_hash, {
      status: row.status,
      reasonCode: row.reason_code || '',
      checkedAt: row.checked_at,
      expired: rowIsExpired(row, now),
    });
  }
  return map;
}

/** 聚合预览统计：停用条目永不排除；同 URL 去重。 */
export function summarizeBookSourceHealthForUrls(db, entries, now = Date.now()) {
  const map = healthMap(db, now);
  let excluded = 0;
  let unknown = 0;
  let unchecked = 0;
  let expired = 0;
  const seen = new Set();
  for (const value of Array.isArray(entries) ? entries : []) {
    const isItem = value !== null && typeof value === 'object';
    const url = isItem ? (value.bookSourceUrl ?? value.url) : value;
    const disabled = isItem && value.enabled === false;
    const hash = hashOf(url);
    if (seen.has(hash)) continue;
    seen.add(hash);
    const health = map.get(hash);
    if (!health) {
      unchecked += 1;
      continue;
    }
    if (health.expired) expired += 1;
    if (!disabled && health.status === 'suspect' && !health.expired) excluded += 1;
    if (health.status === 'unknown' || health.expired) unknown += 1;
  }
  return {
    merged: seen.size,
    excluded,
    retained: seen.size - excluded,
    unknown,
    unchecked,
    expired,
  };
}

export function latestMap(db) {
  const map = new Map();
  for (const row of latestRows(db)) map.set(row.source_hash, row);
  return map;
}

export function runLimitState(db, timing, now = Date.now(), trigger = 'manual') {
  const row = db
    .prepare(
      `SELECT started_at FROM book_source_check_runs
       WHERE trigger = ? ORDER BY started_at DESC LIMIT 1`,
    )
    .get(trigger);
  if (!row) return { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  const started = Date.parse(row.started_at);
  if (!Number.isFinite(started)) return { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  const next = started + timing.manualCooldownMs;
  if (now >= next) return { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  return {
    limited: true,
    retryAfterSeconds: Math.ceil((next - now) / 1000),
    nextAllowedAt: new Date(next).toISOString(),
  };
}

export function singleLimitStateOfRow(row, timing, now = Date.now()) {
  const checked = Date.parse(String(row?.checked_at || ''));
  if (!Number.isFinite(checked)) {
    return { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  }
  const next = checked + timing.singleCooldownMs;
  if (now >= next) return { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  return {
    limited: true,
    retryAfterSeconds: Math.ceil((next - now) / 1000),
    nextAllowedAt: new Date(next).toISOString(),
  };
}

export function singleLimitState(db, timing, hash, now = Date.now()) {
  const row = db
    .prepare(
      `SELECT checked_at FROM book_source_checks
       WHERE source_hash = ? AND trigger = 'single'
       ORDER BY id DESC LIMIT 1`,
    )
    .get(String(hash));
  return singleLimitStateOfRow(row, timing, now);
}

function deleteIds(db, table, ids) {
  if (!ids.length) return;
  const stmt = db.prepare(`DELETE FROM ${table} WHERE id = ?`);
  for (const id of ids) stmt.run(id);
}

export function purgeBookSourceCheckData(db, now = Date.now()) {
  const cutoff90 = new Date(now - 90 * 24 * 3600 * 1000).toISOString();
  const cutoff180 = new Date(now - 180 * 24 * 3600 * 1000).toISOString();
  let deleted = 0;
  const aged = db
    .prepare('SELECT id FROM book_source_checks WHERE checked_at < ? LIMIT 500')
    .all(cutoff180);
  deleteIds(
    db,
    'book_source_checks',
    aged.map((row) => row.id),
  );
  deleted += aged.length;
  if (deleted < 500) {
    const extra = db
      .prepare(
        `SELECT id FROM (
             SELECT id, checked_at,
               ROW_NUMBER() OVER (PARTITION BY source_hash ORDER BY id DESC) AS rn
             FROM book_source_checks
           )
           WHERE rn > 10 OR (rn > 1 AND checked_at < ?)
           LIMIT ?`,
      )
      .all(cutoff90, 500 - deleted);
    deleteIds(
      db,
      'book_source_checks',
      extra.map((row) => row.id),
    );
    deleted += extra.length;
  }
  let deletedRuns = 0;
  const agedRuns = db
    .prepare('SELECT run_id FROM book_source_check_runs WHERE started_at < ? LIMIT 500')
    .all(cutoff180);
  for (const row of agedRuns) {
    db.prepare('DELETE FROM book_source_check_runs WHERE run_id = ?').run(row.run_id);
  }
  deletedRuns += agedRuns.length;
  if (deletedRuns < 500) {
    const extraRuns = db
      .prepare(
        `SELECT run_id FROM (
             SELECT run_id, ROW_NUMBER() OVER (ORDER BY started_at DESC, run_id DESC) AS rn
             FROM book_source_check_runs
           )
           WHERE rn > 50
           LIMIT ?`,
      )
      .all(500 - deletedRuns);
    for (const row of extraRuns) {
      db.prepare('DELETE FROM book_source_check_runs WHERE run_id = ?').run(row.run_id);
    }
    deletedRuns += extraRuns.length;
  }
  return { checks: deleted, runs: deletedRuns };
}
