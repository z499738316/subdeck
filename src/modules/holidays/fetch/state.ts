/* S4-23 C2：拉取状态与缓存行写入；db 由调用方注入（B3a 参数化）。 */
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';
import type { HolidayFetchResult } from './document.js';

/** `holiday_cache` 行形状（SELECT * 列；值仍由 String/Number/JSON 解析归一）。 */
export interface HolidayCacheRow extends SqlRow {
  year: number;
  source: string;
  source_years: string;
  holidays_json: string;
  workdays_json: string;
  fetched_at: string;
  checked_at: string;
  etag: string;
  last_modified: string;
  entries: number;
  payload_bytes: number;
  papers_json: string;
  status: string;
  warnings_json: string;
}

/** `holiday_fetch_state` 行形状（列名与 SQL 一致）。 */
export interface HolidayFetchStateRow extends SqlRow {
  source: string;
  year: number;
  last_attempt_at: string;
  last_success_at: string;
  last_error_at: string;
  last_error_code: string;
  last_error_host: string;
  last_http_status: number;
  next_retry_at: string;
  consecutive_failures: number;
}

/** `listHolidayFetchStates` 对外行（camelCase，供 describe/refresh 读取）。 */
export interface HolidayFetchState {
  source: string;
  year: number;
  lastAttemptAt: string;
  lastSuccessAt: string;
  lastErrorAt: string;
  lastErrorCode: string;
  lastErrorHost: string;
  lastHttpStatus: number;
  nextRetryAt: string;
  consecutiveFailures: number;
}

/** `writeCacheRow` 的写入输入（由 refresh 域按成功结果组装）。 */
export interface HolidayCacheRowInput {
  year: number;
  source: string;
  sourceYears: number[];
  holidays: string[];
  workdays: string[];
  fetchedAt: string;
  checkedAt: string;
  etag?: string;
  lastModified?: string;
  entries?: number;
  payloadBytes?: number;
  papers?: string[];
  status?: string;
  warnings?: string[];
}

export function cacheRows(db: PlatformDatabase, year: unknown): HolidayCacheRow {
  // 边界：SQL 列形状由本文件 SELECT * 决定。
  return db
    .prepare('SELECT * FROM holiday_cache WHERE year = ?')
    .get(Number(year)) as HolidayCacheRow;
}

export function writeCacheRow(
  db: PlatformDatabase,
  bumpCacheVersion: () => void,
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
  }: HolidayCacheRowInput,
): void {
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
export function touchCacheChecked(
  db: PlatformDatabase,
  nowIso: (now: number) => string,
  bumpCacheVersion: () => void,
  year: number,
  now: number,
  result: HolidayFetchResult,
): void {
  db.prepare(
    `UPDATE holiday_cache
        SET checked_at = ?, status = 'ok', etag = ?, last_modified = ?
      WHERE year = ? AND status != 'conflict'`,
  ).run(nowIso(now), String(result.etag || ''), String(result.lastModified || ''), Number(year));
  bumpCacheVersion();
}

export function writeFetchState(
  db: PlatformDatabase,
  nowIso: (now: number) => string,
  retryMs: number,
  source: string,
  year: number,
  { result, now, refreshHours }: { result: HolidayFetchResult; now: number; refreshHours: number },
): void {
  const row = db
    .prepare('SELECT * FROM holiday_fetch_state WHERE source = ? AND year = ?')
    .get(source, year) as HolidayFetchStateRow;
  const consecutive = result.ok ? 0 : Number(row?.consecutive_failures || 0) + 1;
  let nextRetryAt: string | null = null;
  if (!result.ok) {
    nextRetryAt = nowIso(result.notPublished ? now + refreshHours * 3600_000 : now + retryMs);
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

export function listHolidayFetchStates(db: PlatformDatabase): HolidayFetchState[] {
  // 边界：SQL 列形状由本文件 SELECT * 决定；值仍按 Number/String 归一。
  const rows = db
    .prepare('SELECT * FROM holiday_fetch_state ORDER BY year ASC, source ASC')
    .all() as HolidayFetchStateRow[];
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
