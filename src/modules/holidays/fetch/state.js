/* S4-23 C2：拉取状态与缓存行写入；db 直连、版本递增/时间工具由根门面注入。 */
import { db } from '../../../db.js';

export function cacheRows(year) {
  return db.prepare('SELECT * FROM holiday_cache WHERE year = ?').get(Number(year));
}

export function writeCacheRow(
  bumpCacheVersion,
  {
    year,
    source,
    sourceYears,
    holidays,
    workdays,
    fetchedAt,
    checkedAt,
    etag = '',
    lastModified = '',
    entries = 0,
    payloadBytes = 0,
    papers = [],
    status = 'ok',
    warnings = [],
  },
) {
  db.prepare(
    `INSERT INTO holiday_cache
      (year, source, source_years, holidays_json, workdays_json, fetched_at,
       checked_at, etag, last_modified, entries, payload_bytes, papers_json,
       status, warnings_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(year) DO UPDATE SET
       source = excluded.source,
       source_years = excluded.source_years,
       holidays_json = excluded.holidays_json,
       workdays_json = excluded.workdays_json,
       fetched_at = excluded.fetched_at,
       checked_at = excluded.checked_at,
       etag = excluded.etag,
       last_modified = excluded.last_modified,
       entries = excluded.entries,
       payload_bytes = excluded.payload_bytes,
       papers_json = excluded.papers_json,
       status = excluded.status,
       warnings_json = excluded.warnings_json`,
  ).run(
    Number(year),
    String(source),
    JSON.stringify(sourceYears || []),
    JSON.stringify([...new Set(holidays || [])].sort()),
    JSON.stringify([...new Set(workdays || [])].sort()),
    String(fetchedAt),
    String(checkedAt),
    String(etag || ''),
    String(lastModified || ''),
    Number(entries) || 0,
    Number(payloadBytes) || 0,
    JSON.stringify(papers || []),
    String(status),
    JSON.stringify(warnings || []),
  );
  bumpCacheVersion();
}

/** 304：只延长新鲜期，不重写放假/补班数据。 */
export function touchCacheChecked(nowIso, bumpCacheVersion, year, now, result) {
  db.prepare(
    `UPDATE holiday_cache
        SET checked_at = ?, status = 'ok', etag = ?, last_modified = ?
      WHERE year = ? AND status != 'conflict'`,
  ).run(nowIso(now), String(result.etag || ''), String(result.lastModified || ''), Number(year));
  bumpCacheVersion();
}

export function writeFetchState(
  nowIso,
  HOLIDAY_RETRY_MS,
  source,
  year,
  result,
  { now, refreshHours },
) {
  const row = db
    .prepare('SELECT * FROM holiday_fetch_state WHERE source = ? AND year = ?')
    .get(source, year);
  const consecutive = result.ok ? 0 : Number(row?.consecutive_failures || 0) + 1;
  let nextRetryAt = null;
  if (!result.ok) {
    nextRetryAt = nowIso(
      result.notPublished ? now + refreshHours * 3600_000 : now + HOLIDAY_RETRY_MS,
    );
  }
  db.prepare(
    `INSERT INTO holiday_fetch_state
      (source, year, last_attempt_at, last_success_at, last_error_at,
       last_error_code, last_error_host, last_http_status, next_retry_at,
       consecutive_failures)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source, year) DO UPDATE SET
       last_attempt_at = excluded.last_attempt_at,
       last_success_at = COALESCE(excluded.last_success_at, holiday_fetch_state.last_success_at),
       last_error_at = excluded.last_error_at,
       last_error_code = excluded.last_error_code,
       last_error_host = excluded.last_error_host,
       last_http_status = excluded.last_http_status,
       next_retry_at = excluded.next_retry_at,
       consecutive_failures = excluded.consecutive_failures`,
  ).run(
    source,
    year,
    nowIso(now),
    result.ok ? nowIso(now) : null,
    result.ok ? null : nowIso(now),
    result.ok ? '' : result.code || 'error',
    result.ok ? '' : result.host || '',
    result.ok ? 0 : Number(result.httpStatus) || 0,
    nextRetryAt,
    consecutive,
  );
}

export function listHolidayFetchStates() {
  const rows = db.prepare('SELECT * FROM holiday_fetch_state ORDER BY year ASC, source ASC').all();
  return rows.map((row) => ({
    source: row.source,
    year: Number(row.year),
    lastAttemptAt: row.last_attempt_at || '',
    lastSuccessAt: row.last_success_at || '',
    lastErrorAt: row.last_error_at || '',
    lastErrorCode: row.last_error_code || '',
    lastErrorHost: row.last_error_host || '',
    lastHttpStatus: Number(row.last_http_status) || 0,
    nextRetryAt: row.next_retry_at || '',
    consecutiveFailures: Number(row.consecutive_failures) || 0,
  }));
}
