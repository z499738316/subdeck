/* S4-23 C2：fetch 域组合点；deps 由根门面冻结注入，不反引根、不引用 parse/window。 */
import { HttpError } from '../../../infra/errors.js';
import type { PlatformDatabase } from '../../../types/db.js';
import { fetchHolidayDocument } from './document.js';
import type { HolidayDocumentDeps, HolidayFetchResult } from './document.js';
import {
  cacheRows,
  listHolidayFetchStates,
  touchCacheChecked,
  writeCacheRow,
  writeFetchState,
} from './state.js';
import type { HolidayCacheRow, HolidayCacheRowInput, HolidayFetchState } from './state.js';

/** 单年拉取选项：刷新窗口的 now/deadline 与配置的刷新间隔。 */
export interface HolidayFetchForYearOptions {
  now: number;
  deadline: number;
  refreshHours: number;
  signal?: AbortSignal;
}

/** fetch 域依赖：文档拉取 + DB/版本/状态写入。 */
export interface HolidayFetchDomainDeps extends HolidayDocumentDeps {
  db: PlatformDatabase;
  nowIso: (now: number) => string;
  bumpCacheVersion: () => void;
  HOLIDAY_RETRY_MS: number;
  HOLIDAY_BACKUP_SOURCE: string;
}

/** fetch 域对外方法。 */
export interface HolidayFetchDomain {
  sourceUrls: (source: string, year: number) => string[];
  fetchForYear: (year: number, options: HolidayFetchForYearOptions) => Promise<HolidayFetchResult>;
  writeCacheRow: (input: HolidayCacheRowInput) => void;
  touchCacheChecked: (year: number, now: number, result: HolidayFetchResult) => void;
  cacheRows: (year: number) => HolidayCacheRow;
  listHolidayFetchStates: () => HolidayFetchState[];
}

function sourceUrls(
  source: string,
  year: number,
  { HOLIDAY_PRIMARY_SOURCE }: { HOLIDAY_PRIMARY_SOURCE: string },
): string[] {
  if (source === HOLIDAY_PRIMARY_SOURCE) {
    return [
      `https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/${year}.json`,
      `https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/${year}.json`,
    ];
  }
  return [`https://timor.tech/api/holiday/year/${year}`];
}

function abortedRefresh(): HttpError {
  return new HttpError(503, '节假日刷新已取消', { code: 'unavailable' });
}

async function fetchPrimaryForYear(
  deps: HolidayFetchDomainDeps,
  year: number,
  { deadline, signal }: HolidayFetchForYearOptions,
): Promise<{
  primaryResult: HolidayFetchResult | null;
  primaryError: HolidayFetchResult | null;
  conditional: HolidayCacheRow | null;
}> {
  const cacheRow = cacheRows(deps.db, year);
  const conditional = cacheRow && cacheRow.status !== 'conflict' ? cacheRow : null;
  let primaryError: HolidayFetchResult | null = null;
  let primaryResult: HolidayFetchResult | null = null;
  for (const url of sourceUrls(deps.HOLIDAY_PRIMARY_SOURCE, year, deps)) {
    if (signal?.aborted) throw abortedRefresh();
    const result = await fetchHolidayDocument(
      deps.HOLIDAY_PRIMARY_SOURCE,
      url,
      year,
      { deadline, cacheRow: conditional, signal },
      deps,
    );
    if (signal?.aborted) throw abortedRefresh();
    if (result.ok || result.notPublished) {
      primaryResult = result;
      break;
    }
    primaryError = result;
  }
  return { primaryResult, primaryError, conditional };
}

async function fetchBackupForYear(
  deps: HolidayFetchDomainDeps,
  year: number,
  primaryError: HolidayFetchResult | null,
  conditional: HolidayCacheRow | null,
  { now, deadline, refreshHours, signal }: HolidayFetchForYearOptions,
): Promise<HolidayFetchResult> {
  let backupError: HolidayFetchResult | null = null;
  for (const url of sourceUrls(deps.HOLIDAY_BACKUP_SOURCE, year, deps)) {
    if (signal?.aborted) throw abortedRefresh();
    const result = await fetchHolidayDocument(
      deps.HOLIDAY_BACKUP_SOURCE,
      url,
      year,
      { deadline, cacheRow: conditional, signal },
      deps,
    );
    if (signal?.aborted) throw abortedRefresh();
    if (result.ok || result.notPublished) {
      writeFetchState(
        deps.db,
        deps.nowIso,
        deps.HOLIDAY_RETRY_MS,
        deps.HOLIDAY_BACKUP_SOURCE,
        year,
        {
          result,
          now,
          refreshHours,
        },
      );
      if (result.notPublished && primaryError && !primaryError.notPublished) {
        backupError = result;
        break;
      }
      return { ...result, requestedYear: year, primaryError };
    }
    backupError = result;
  }
  if (!backupError) {
    throw new TypeError('节假日备用源未返回结果');
  }
  writeFetchState(deps.db, deps.nowIso, deps.HOLIDAY_RETRY_MS, deps.HOLIDAY_BACKUP_SOURCE, year, {
    result: backupError,
    now,
    refreshHours,
  });
  // 主源是真实错误（超时/500/校验失败）而备用源只是 404 时，不能用
  // “未发布”掩盖主源故障：保留主源错误码与 host，前端才能展示真实原因。
  if (backupError?.notPublished && primaryError && !primaryError.notPublished) {
    return { ...primaryError, requestedYear: year, primaryError, backupError };
  }
  // 边界：源地址列表至少一项，循环后 backupError 必为失败结果（ok:false）。
  return { ...backupError, requestedYear: year, primaryError };
}

async function fetchForYear(
  deps: HolidayFetchDomainDeps,
  year: number,
  { now, deadline, refreshHours, signal }: HolidayFetchForYearOptions,
): Promise<HolidayFetchResult> {
  if (signal?.aborted) throw abortedRefresh();
  const primary = await fetchPrimaryForYear(deps, year, { now, deadline, refreshHours, signal });
  if (signal?.aborted) throw abortedRefresh();
  const { primaryResult, primaryError, conditional } = primary;
  if (primaryResult) {
    writeFetchState(
      deps.db,
      deps.nowIso,
      deps.HOLIDAY_RETRY_MS,
      deps.HOLIDAY_PRIMARY_SOURCE,
      year,
      {
        result: primaryResult,
        now,
        refreshHours,
      },
    );
    return { ...primaryResult, requestedYear: year };
  }
  if (!primaryError) {
    throw new TypeError('节假日主源未返回结果');
  }
  writeFetchState(deps.db, deps.nowIso, deps.HOLIDAY_RETRY_MS, deps.HOLIDAY_PRIMARY_SOURCE, year, {
    result: primaryError,
    now,
    refreshHours,
  });
  if (signal?.aborted) throw abortedRefresh();
  return fetchBackupForYear(deps, year, primaryError, conditional, {
    now,
    deadline,
    refreshHours,
    signal,
  });
}

export function createHolidayFetchDomain(deps: HolidayFetchDomainDeps): HolidayFetchDomain {
  return {
    sourceUrls: (source, year) => sourceUrls(source, year, deps),
    fetchForYear: (year, options) => fetchForYear(deps, year, options),
    writeCacheRow: (input) => writeCacheRow(deps.db, deps.bumpCacheVersion, input),
    touchCacheChecked: (year, now, result) =>
      touchCacheChecked(deps.db, deps.nowIso, deps.bumpCacheVersion, year, now, result),
    cacheRows: (year) => cacheRows(deps.db, year),
    listHolidayFetchStates: () => listHolidayFetchStates(deps.db),
  };
}
