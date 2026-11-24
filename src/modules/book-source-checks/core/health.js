import { db } from '../../../db.js';
import { BOOK_SOURCE_EXPIRE_DAYS } from './constants.js';
import { hashOf, nowIso } from './helpers.js';
import { reasonLabel } from './labels.js';

/*
 * 书源体检行读写与健康查询（S6-6b-2 自 src/book-source-checks.js 移出）。
 * 3 处 SQL 文本/占位符顺序/返回列与 base 逐字一致；只存 hash/host/状态/指标，
 * 不存完整 URL/header/正文。
 */

function rowToCheck(row) {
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
    reasonLabel: reasonLabel(row.reason_code),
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

function insertCheckRow(result) {
  const at = nowIso();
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

function latestRows() {
  return db
    .prepare(
      `SELECT c.* FROM book_source_checks c
       JOIN (SELECT source_hash, MAX(id) AS id FROM book_source_checks GROUP BY source_hash) m
         ON m.id = c.id`,
    )
    .all();
}

function latestSingleRows() {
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

function rowIsExpired(row, now = Date.now()) {
  const at = Date.parse(row?.checked_at || '');
  if (!Number.isFinite(at)) return false;
  return now - at > BOOK_SOURCE_EXPIRE_DAYS * 24 * 3600 * 1000;
}

/** 最新结果中仍在 30 天内、状态为 suspect 的 source_hash 集合。 */
export function getActiveSuspectHashes(now = Date.now()) {
  const set = new Set();
  for (const row of latestRows()) {
    if (row.status === 'suspect' && !rowIsExpired(row, now)) set.add(row.source_hash);
  }
  return set;
}

/** 返回 hash -> 最新结果（内部使用）。 */
export function getBookSourceHealthMap(now = Date.now()) {
  const map = new Map();
  for (const row of latestRows()) {
    map.set(row.source_hash, {
      status: row.status,
      reasonCode: row.reason_code || '',
      checkedAt: row.checked_at,
      expired: rowIsExpired(row, now),
    });
  }
  return map;
}

/**
 * 聚合预览：按当前合并后的书源条目统计健康过滤结果。
 * 入参可以是 URL 字符串，也可以是解析后的书源条目；停用条目与公开正文一致，永不排除。
 */
export function summarizeBookSourceHealthForUrls(entries, now = Date.now()) {
  const map = getBookSourceHealthMap(now);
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

export { insertCheckRow, latestRows, latestSingleRows, rowIsExpired, rowToCheck };
