/* S4-23 C2：刷新主体（幂等/冷却/跨年冲突/缓存写入）；单例状态由根门面注入。 */
import { HttpError } from '../../../infra/errors.js';
import { moduleLogger, redactUrls } from '../../../infra/logger.js';
import type { HolidayFetchResult } from '../fetch/document.js';
import type { HolidayRecord } from '../parse/index.js';
import type { HolidayFetchForYearOptions } from '../fetch/index.js';
import type { HolidayCacheRow, HolidayCacheRowInput, HolidayFetchState } from '../fetch/state.js';
import type { HolidayRemoteConfig } from '../remote-config.js';
import type { HolidaySnapshotDeps } from './snapshot.js';

/** 注入的日志器：只使用 info/warn 两个方法（生产为 pino child logger）。 */
export interface HolidayLogger {
  info: (message: string, fields?: Record<string, unknown>) => void;
  warn: (message: string, fields?: Record<string, unknown>) => void;
}

export interface HolidayRefreshResultItem {
  year: number;
  status: string;
  source: string;
  code: string;
  host: string;
  httpStatus: number;
  durationMs: number;
  bytes: number;
  entries: number;
  primaryError: { code: string; host: string; httpStatus: number } | null;
}

/** 刷新窗口入参：years/trigger 由调用方给出（缺省时既有运行期会抛错）。 */
export interface HolidayRefreshOptions {
  years?: number[];
  trigger?: string;
  now?: number;
  logger?: HolidayLogger;
  signal?: AbortSignal;
}

/** 刷新窗口结果：既有响应字段全部保留，skipped 只在并发自动刷新时出现。 */
export interface HolidayRefreshResult {
  ok?: boolean;
  partial?: boolean;
  incompleteYears?: number[];
  results?: HolidayRefreshResultItem[];
  years?: number[];
  conflictYears?: number[];
  refreshedAt?: string;
  trigger?: string;
  skipped?: boolean;
}

/** 刷新窗口依赖：只读配置/快照 + fetch 域方法与缓存写入。 */
export interface HolidayWindowDeps extends HolidaySnapshotDeps {
  refreshState: { running: boolean; lastManualAt: number };
  readHolidayRemoteConfig: () => HolidayRemoteConfig;
  listHolidayFetchStates: () => HolidayFetchState[];
  holidayWindowYears: (now: number) => number[];
  cacheRows: (year: number) => HolidayCacheRow;
  setSetting: (key: string, value: string) => void;
  nowIso: (now: number) => string;
  fetchForYear: (year: number, options: HolidayFetchForYearOptions) => Promise<HolidayFetchResult>;
  writeCacheRow: (input: HolidayCacheRowInput) => void;
  touchCacheChecked: (year: number, now: number, result: HolidayFetchResult) => void;
  refreshHolidayWindow: (options: HolidayRefreshOptions) => Promise<HolidayRefreshResult>;
  HOLIDAY_MANUAL_COOLDOWN_MS: number;
  HOLIDAY_REFRESH_TOTAL_MS: number;
  HOLIDAY_LAST_MANUAL_SETTING: string;
  // 既有运行期由 buildWindowDomain 注入；缺省时 1h 失败重试回退按既有语义不跳过。
  HOLIDAY_RETRY_MS?: number;
  MIN_YEAR: number;
  MAX_YEAR: number;
  MAX_ENTRIES_PER_KIND: number;
  LOG_MODULE: string;
  holidayLogger: HolidayLogger;
}

interface ConflictDoc {
  source?: string;
  year?: number;
}

interface ConflictEntry {
  offDay: boolean;
  year: number;
  docs: ConflictDoc[];
}

interface YearEntries {
  holidays: Set<string>;
  workdays: Set<string>;
  sourceYears: Set<number>;
  papers: Set<string>;
  entries: number;
  payloadBytes: number;
  etag: string;
  lastModified: string;
}

/** prepareRefresh 的既有运行期形状：年份数组；并发跳过时返回对象（非数组）。 */
type HolidayRefreshPreparation = number[] & {
  skipped?: boolean;
  results?: HolidayRefreshResultItem[];
  years?: number[];
};

// fetch 层成功/失败结果均由构造器固定写入 records/requestedYear/source；
// 缺失只可能是构造错误，与迁移前迭代 undefined / 传 undefined 抛 TypeError 同样不可达。
function fetchedRecords(result: HolidayFetchResult): HolidayRecord[] {
  if (result.records === undefined) throw new TypeError('节假日结果缺少 records');
  return result.records;
}

function requestedYearOf(result: HolidayFetchResult): number {
  if (result.requestedYear === undefined) throw new TypeError('节假日结果缺少 requestedYear');
  return result.requestedYear;
}

function sourceOf(result: HolidayFetchResult): string {
  if (result.source === undefined) throw new TypeError('节假日结果缺少 source');
  return result.source;
}

function collectConflict(fetched: HolidayFetchResult[]): Set<number> {
  const byDate = new Map<string, ConflictEntry>();
  const conflictYears = new Set<number>();
  for (const result of fetched) {
    if (!result.ok) continue;
    for (const record of fetchedRecords(result)) {
      const existing = byDate.get(record.date);
      if (!existing) {
        byDate.set(record.date, {
          offDay: record.offDay,
          year: record.year,
          docs: [{ source: result.source, year: result.requestedYear }],
        });
      } else {
        existing.docs.push({ source: result.source, year: result.requestedYear });
        if (existing.offDay !== record.offDay) conflictYears.add(record.year);
      }
    }
  }
  return conflictYears;
}

function touchNotModified(
  fetched: HolidayFetchResult[],
  now: number,
  deps: HolidayWindowDeps,
): void {
  for (const result of fetched) {
    if (result.ok && result.notModified) {
      deps.touchCacheChecked(requestedYearOf(result), now, result);
    }
  }
}

function collectEntriesByYear(
  fetched: HolidayFetchResult[],
  successful: Map<number, HolidayFetchResult>,
): Map<number, YearEntries> {
  const entriesByYear = new Map<number, YearEntries>();
  for (const result of fetched) {
    if (!result.ok) continue;
    const requestedYear = requestedYearOf(result);
    const own: YearEntries = entriesByYear.get(requestedYear) || {
      holidays: new Set(),
      workdays: new Set(),
      sourceYears: new Set(),
      papers: new Set(),
      entries: 0,
      payloadBytes: 0,
      etag: '',
      lastModified: '',
    };
    for (const record of fetchedRecords(result)) {
      if (record.year !== requestedYear) continue;
      if (record.offDay) own.holidays.add(record.date);
      else own.workdays.add(record.date);
      own.sourceYears.add(requestedYear);
      own.entries += 1;
    }
    own.payloadBytes += Number(result.bytes) || 0;
    if (!own.etag) own.etag = result.etag || '';
    if (!own.lastModified) own.lastModified = result.lastModified || '';
    for (const paper of result.papers || []) own.papers.add(paper);
    entriesByYear.set(requestedYear, own);

    // 跨年文件里属于同一年份的日期也计入 source_years / entries，但只有
    // 该年份自己的文件成功时才允许写缓存，避免用一天数据替换全年。
    for (const record of fetchedRecords(result)) {
      if (record.year === requestedYear) continue;
      const target = entriesByYear.get(record.year);
      if (!target || !successful.has(record.year)) continue;
      target.sourceYears.add(requestedYear);
      target.entries += 1;
    }
  }
  return entriesByYear;
}

function writeSuccessfulYears(
  entriesByYear: Map<number, YearEntries>,
  conflictYears: Set<number>,
  successful: Map<number, HolidayFetchResult>,
  now: number,
  deps: HolidayWindowDeps,
): void {
  for (const [year, own] of entriesByYear) {
    if (conflictYears.has(year)) continue;
    const successfulResult = successful.get(year);
    if (!successfulResult) continue;
    if (own.holidays.size + own.workdays.size === 0) continue;
    if (
      own.holidays.size > deps.MAX_ENTRIES_PER_KIND ||
      own.workdays.size > deps.MAX_ENTRIES_PER_KIND
    ) {
      continue;
    }
    deps.writeCacheRow({
      year,
      source: sourceOf(successfulResult),
      sourceYears: [...own.sourceYears].sort((a, b) => a - b),
      holidays: [...own.holidays],
      workdays: [...own.workdays],
      fetchedAt: deps.nowIso(now),
      checkedAt: deps.nowIso(now),
      etag: own.etag,
      lastModified: own.lastModified,
      entries: own.entries,
      payloadBytes: own.payloadBytes,
      papers: [...own.papers],
      status: 'ok',
      warnings: [],
    });
  }
}

function writeConflictYears(
  conflictYears: Set<number>,
  requested: number[],
  fetched: HolidayFetchResult[],
  successful: Map<number, HolidayFetchResult>,
  now: number,
  deps: HolidayWindowDeps,
): void {
  for (const year of conflictYears) {
    if (!requested.includes(year) && !successful.has(year)) continue;
    const source =
      successful.get(year)?.source || successful.get(requested[0])?.source || 'unknown';
    deps.writeCacheRow({
      year,
      source,
      sourceYears: requested.filter((value) =>
        fetched.some(
          (result) =>
            result.ok &&
            requestedYearOf(result) === value &&
            fetchedRecords(result).some((record) => record.year === year),
        ),
      ),
      holidays: [],
      workdays: [],
      fetchedAt: deps.nowIso(now),
      checkedAt: deps.nowIso(now),
      status: 'conflict',
      warnings: ['跨年文件对同一天给出相反的放假/补班结论，已回退内置表'],
    });
  }
}

function toRefreshResults(
  fetched: HolidayFetchResult[],
  conflictYears: Set<number>,
): HolidayRefreshResultItem[] {
  return fetched.map((result) => {
    const requestedYear = requestedYearOf(result);
    const status = conflictYears.has(requestedYear)
      ? 'conflict'
      : result.ok
        ? 'success'
        : result.notPublished
          ? 'not_published'
          : 'error';
    return {
      year: requestedYear,
      status,
      source: result.source || '',
      code: result.code || '',
      host: result.host || '',
      httpStatus: Number(result.httpStatus) || 0,
      durationMs: Number(result.durationMs) || 0,
      bytes: Number(result.bytes) || 0,
      entries: (result.records || []).length,
      primaryError: result.primaryError
        ? {
            code: result.primaryError.code || '',
            host: result.primaryError.host || '',
            httpStatus: Number(result.primaryError.httpStatus) || 0,
          }
        : null,
    };
  });
}

function logRefreshResult(
  result: HolidayFetchResult,
  logger: HolidayLogger,
  deps: HolidayWindowDeps,
): void {
  const status = result.ok ? 'ok' : result.notPublished ? 'not_published' : 'error';
  moduleLogger(deps.LOG_MODULE, logger).info('节假日刷新结果', {
    source: result.source || 'unknown',
    year: result.requestedYear ?? result.year ?? '',
    status,
    http: Number(result.httpStatus) || 0,
    durationMs: Number(result.durationMs) || 0,
    bytes: Number(result.bytes) || 0,
    entries: (result.records || []).length,
    error: result.code || '',
    host: result.host || '',
  });
}

export async function autoRefreshTick(
  deps: HolidayWindowDeps,
  now = Date.now(),
  logger: HolidayLogger = deps.holidayLogger,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return;
  const config = deps.readHolidayRemoteConfig();
  if (!config.enabled || deps.refreshState.running) return;
  const states = deps.listHolidayFetchStates();
  const latestAttemptByYear = new Map<number, { at: number; row: HolidayFetchState }>();
  for (const row of states) {
    const current = latestAttemptByYear.get(row.year);
    const at = Date.parse(row.lastAttemptAt) || 0;
    if (!current || at > current.at) latestAttemptByYear.set(row.year, { at, row });
  }
  const due = [];
  for (const year of deps.holidayWindowYears(now)) {
    const cache = deps.cacheRows(year);
    if (cache) {
      const fetched = Date.parse(cache.fetched_at) || 0;
      const checked = Date.parse(cache.checked_at) || 0;
      const freshBase = Math.max(fetched, checked);
      const fresh = freshBase > 0 && now - freshBase <= config.refreshHours * 3600_000;
      if (fresh) continue;
    }
    const recentAttempt = latestAttemptByYear.get(year);
    if (recentAttempt && Date.parse(recentAttempt.row.nextRetryAt) > now) continue;
    // 失败重试不超过每小时 1 次；成功缓存过期后立即进入本轮。
    if (
      !cache &&
      recentAttempt &&
      recentAttempt.at &&
      deps.HOLIDAY_RETRY_MS !== undefined &&
      now - recentAttempt.at < deps.HOLIDAY_RETRY_MS &&
      recentAttempt.row.lastErrorCode &&
      recentAttempt.row.lastErrorCode !== 'not_published'
    ) {
      continue;
    }
    due.push(year);
  }
  if (!due.length) return;
  try {
    await deps.refreshHolidayWindow({ years: due, trigger: 'auto', now, logger, signal });
  } catch (err) {
    if (signal?.aborted) return;
    // 后台失败只记录脱敏原因（错误码优先，message 去 URL），不影响服务运行。
    const detail = err as { code?: unknown; message?: unknown } | null | undefined;
    const error = redactUrls(detail?.code || detail?.message || 'unknown');
    moduleLogger(deps.LOG_MODULE, logger).warn('节假日自动刷新失败', { years: due, error });
  }
}

function prepareRefresh(
  deps: HolidayWindowDeps,
  {
    years,
    trigger,
    now,
    config,
  }: {
    years: number[] | undefined;
    trigger: string | undefined;
    now: number;
    config: HolidayRemoteConfig;
  },
): number[] | { skipped: true; results: never[]; years: number[] } {
  if (years === undefined) throw new TypeError('刷新需要 years');
  const requested = [...new Set(years.map(Number))]
    .filter((year) => Number.isInteger(year) && year >= deps.MIN_YEAR && year <= deps.MAX_YEAR)
    .sort((a, b) => a - b);
  if (!requested.length) {
    throw new HttpError(400, '没有需要刷新的年份', { code: 'invalid_holiday_year' });
  }
  if (deps.refreshState.running) {
    if (trigger === 'manual') {
      throw new HttpError(409, '已有刷新任务进行中', { code: 'refresh_in_progress' });
    }
    return { skipped: true, results: [], years: requested };
  }
  if (trigger === 'manual') {
    const stored = Date.parse(config.lastManualRefreshAt) || 0;
    const last = Math.max(stored, deps.refreshState.lastManualAt);
    const waitMs = deps.HOLIDAY_MANUAL_COOLDOWN_MS - (now - last);
    if (last && waitMs > 0) {
      throw new HttpError(429, `刷新过于频繁，请 ${Math.ceil(waitMs / 1000)} 秒后重试`, {
        code: 'refresh_too_frequent',
        retryAfterSeconds: Math.ceil(waitMs / 1000),
      });
    }
    deps.refreshState.lastManualAt = now;
    deps.setSetting(deps.HOLIDAY_LAST_MANUAL_SETTING, deps.nowIso(now));
  }
  return requested;
}

function requireRemoteEnabled(config: HolidayRemoteConfig): void {
  if (!config.enabled) {
    throw new HttpError(409, '远程节假日拉取已关闭', { code: 'remote_disabled' });
  }
}

export async function refreshHolidayWindow(
  deps: HolidayWindowDeps,
  options: HolidayRefreshOptions = {},
): Promise<HolidayRefreshResult> {
  const { years, trigger, now = Date.now(), signal } = options;
  const logger = options.logger ?? deps.holidayLogger;
  if (signal?.aborted) return { skipped: true };
  const config = deps.readHolidayRemoteConfig();
  requireRemoteEnabled(config);
  // 边界：并发跳过分支返回对象（非数组），类型层用交叉兼容两种既有运行期形状。
  const prepared = prepareRefresh(deps, {
    years,
    trigger,
    now,
    config,
  }) as HolidayRefreshPreparation;
  if (prepared.skipped) return prepared;
  const requested = prepared;

  deps.refreshState.running = true;
  const deadline = now + deps.HOLIDAY_REFRESH_TOTAL_MS;
  try {
    const fetchOptions = { now, deadline, refreshHours: config.refreshHours, signal };
    const fetched = await Promise.all(
      requested.map((year) => deps.fetchForYear(year, fetchOptions)),
    );
    if (signal?.aborted) return { skipped: true };
    for (const result of fetched) logRefreshResult(result, logger, deps);

    // 跨年冲突检测：同一天在两个年份文件里 offDay 相反时，该日期所属年份
    // 的远程数据整体作废；不做猜测、不静默纠正。
    const conflictYears = collectConflict(fetched);
    const successful = new Map(
      fetched
        .filter((result) => result.ok)
        .map((result): [number, HolidayFetchResult] => [requestedYearOf(result), result]),
    );
    touchNotModified(fetched, now, deps);
    const entriesByYear = collectEntriesByYear(fetched, successful);
    writeSuccessfulYears(entriesByYear, conflictYears, successful, now, deps);
    writeConflictYears(conflictYears, requested, fetched, successful, now, deps);

    const results = toRefreshResults(fetched, conflictYears);
    const incompleteYears = results
      .filter((item) => item.status === 'error' && item.code === 'timeout')
      .map((item) => item.year);
    return {
      ok: results.every((item) => item.status === 'success' || item.status === 'not_published'),
      partial: incompleteYears.length > 0,
      incompleteYears,
      results,
      years: requested,
      conflictYears: [...conflictYears].sort((a, b) => a - b),
      refreshedAt: deps.nowIso(now),
      trigger,
    };
  } finally {
    deps.refreshState.running = false;
  }
}
