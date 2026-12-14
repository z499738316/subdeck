/* S4-23 C2：缓存快照（只读）；db 由调用方注入（B3a 参数化）。 */
import type { PlatformDatabase } from '../../../types/db.js';
import type { HolidayCacheRow } from '../fetch/state.js';
import type { HolidayRemoteConfig } from '../remote-config.js';

/** 缓存行的对外原貌（JSON 列已解析为数组）；rawRows 只读展示用。 */
export interface HolidayCacheRawRow {
  year: number;
  source: string;
  sourceYears: number[];
  holidays: string[];
  workdays: string[];
  fetchedAt: string;
  checkedAt: string;
  etag: string;
  lastModified: string;
  entries: number;
  payloadBytes: number;
  papers: string[];
  status: string;
  warnings: string[];
}

/** 启用远程时的快照行：附带新鲜度与年龄（304 只更新 checked，不重置 age）。 */
export interface HolidayCacheSnapshotRow extends HolidayCacheRawRow {
  ageMs: number | null;
}

export interface HolidayCacheSnapshot {
  enabled: boolean;
  refreshHours: number;
  lastManualRefreshAt: string;
  rows: Map<number, HolidayCacheSnapshotRow>;
  conflictYears: Set<number>;
  rawRows: Map<number, HolidayCacheRawRow>;
}

export interface HolidaySnapshotDeps {
  db: PlatformDatabase;
  readHolidayRemoteConfig: () => HolidayRemoteConfig;
}

function parseJsonArray(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value ?? '[]'));
    // JSON 列按字符串数组读取；日期项仍由 calendar 的 dateFromString 逐项校验。
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function disabledRawRow(row: HolidayCacheRow): HolidayCacheRawRow {
  const year = Number(row.year);
  return {
    year,
    source: String(row.source || ''),
    sourceYears: parseJsonArray(row.source_years).map(Number).filter(Number.isInteger),
    holidays: parseJsonArray(row.holidays_json),
    workdays: parseJsonArray(row.workdays_json),
    fetchedAt: String(row.fetched_at || ''),
    checkedAt: String(row.checked_at || ''),
    etag: String(row.etag || ''),
    lastModified: String(row.last_modified || ''),
    entries: Number(row.entries) || 0,
    payloadBytes: Number(row.payload_bytes) || 0,
    papers: parseJsonArray(row.papers_json),
    status: String(row.status || 'ok'),
    warnings: parseJsonArray(row.warnings_json),
  };
}

function readDisabledSnapshot(
  db: PlatformDatabase,
  snapshot: HolidayCacheSnapshot,
): HolidayCacheSnapshot {
  // 关闭远程拉取仍保留并展示缓存原貌（只读），但不参与求值。
  const cached = db
    .prepare('SELECT * FROM holiday_cache ORDER BY year ASC')
    .all() as HolidayCacheRow[];
  for (const row of cached) {
    const year = Number(row.year);
    snapshot.rawRows.set(year, disabledRawRow(row));
    if (String(row.status) === 'conflict') snapshot.conflictYears.add(year);
  }
  return snapshot;
}

function rawRow(row: HolidayCacheRow): HolidayCacheRawRow {
  const year = Number(row.year);
  const raw: HolidayCacheRawRow = {
    year,
    source: String(row.source || ''),
    sourceYears: parseJsonArray(row.source_years).map(Number).filter(Number.isInteger),
    holidays: parseJsonArray(row.holidays_json),
    workdays: parseJsonArray(row.workdays_json),
    fetchedAt: String(row.fetched_at || ''),
    checkedAt: String(row.checked_at || ''),
    etag: String(row.etag || ''),
    lastModified: String(row.last_modified || ''),
    entries: Number(row.entries) || 0,
    payloadBytes: Number(row.payload_bytes) || 0,
    papers: parseJsonArray(row.papers_json),
    status: String(row.status || 'ok'),
    warnings: parseJsonArray(row.warnings_json),
  };
  return raw;
}

function readEnabledSnapshot(
  db: PlatformDatabase,
  snapshot: HolidayCacheSnapshot,
  config: HolidayRemoteConfig,
  now: number,
): HolidayCacheSnapshot {
  const rows = db
    .prepare('SELECT * FROM holiday_cache ORDER BY year ASC')
    .all() as HolidayCacheRow[];
  for (const row of rows) {
    const raw = rawRow(row);
    snapshot.rawRows.set(Number(row.year), raw);
    if (raw.status === 'conflict') {
      snapshot.conflictYears.add(raw.year);
      continue;
    }
    const fetched = Date.parse(raw.fetchedAt) || 0;
    const checked = Date.parse(raw.checkedAt) || 0;
    const age = now - fetched;
    // 304 只更新 checked_at；以最近一次成功核对时间计算新鲜度，
    // 但 UI 的「最近更新」仍展示 fetched_at。
    const freshBase = Math.max(fetched, checked);
    const fresh = freshBase > 0 && now - freshBase <= config.refreshHours * 3600_000;
    snapshot.rows.set(raw.year, {
      ...raw,
      status: fresh ? 'fresh' : 'stale',
      ageMs: fetched > 0 ? Math.max(0, age) : null,
    });
  }
  return snapshot;
}

/**
 * 读取本地快照。总开关关闭时 rows 为空（缓存保留在 rawRows 供管理端展示，
 * 但不参与求值）。永远不发起网络。
 * 返回 rows: Map<year, {holidays:Set, workdays:Set, status, ...}>。
 */
export function readHolidayCacheSnapshot(
  deps: HolidaySnapshotDeps,
  { now = Date.now() }: { now?: number } = {},
): HolidayCacheSnapshot {
  const config = deps.readHolidayRemoteConfig();
  const snapshot: HolidayCacheSnapshot = {
    enabled: config.enabled,
    refreshHours: config.refreshHours,
    lastManualRefreshAt: config.lastManualRefreshAt,
    rows: new Map(),
    conflictYears: new Set(),
    rawRows: new Map(),
  };
  if (!config.enabled) return readDisabledSnapshot(deps.db, snapshot);
  return readEnabledSnapshot(deps.db, snapshot, config, now);
}
