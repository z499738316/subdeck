/* S4-23 C2：fetch 域组合点；deps 由根门面冻结注入，不反引根、不引用 parse/window。 */
import { fetchHolidayDocument } from './document.js';
import {
  cacheRows,
  listHolidayFetchStates,
  touchCacheChecked,
  writeCacheRow,
  writeFetchState,
} from './state.js';

function sourceUrls(source, year, { HOLIDAY_PRIMARY_SOURCE }) {
  if (source === HOLIDAY_PRIMARY_SOURCE) {
    return [
      `https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/${year}.json`,
      `https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/${year}.json`,
    ];
  }
  return [`https://timor.tech/api/holiday/year/${year}`];
}

async function fetchPrimaryForYear(deps, year, { deadline }) {
  const cacheRow = cacheRows(deps.db, year);
  const conditional = cacheRow && cacheRow.status !== 'conflict' ? cacheRow : null;
  let primaryError = null;
  let primaryResult = null;
  for (const url of sourceUrls(deps.HOLIDAY_PRIMARY_SOURCE, year, deps)) {
    const result = await fetchHolidayDocument(
      deps.HOLIDAY_PRIMARY_SOURCE,
      url,
      year,
      { deadline, cacheRow: conditional },
      deps,
    );
    if (result.ok || result.notPublished) {
      primaryResult = result;
      break;
    }
    primaryError = result;
  }
  return { primaryResult, primaryError, conditional };
}

async function fetchBackupForYear(
  deps,
  year,
  primaryError,
  conditional,
  { now, deadline, refreshHours },
) {
  let backupError = null;
  for (const url of sourceUrls(deps.HOLIDAY_BACKUP_SOURCE, year, deps)) {
    const result = await fetchHolidayDocument(
      deps.HOLIDAY_BACKUP_SOURCE,
      url,
      year,
      { deadline, cacheRow: conditional },
      deps,
    );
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
  return { ...backupError, requestedYear: year, primaryError };
}

async function fetchForYear(deps, year, { now, deadline, refreshHours }) {
  const primary = await fetchPrimaryForYear(deps, year, { now, deadline, refreshHours });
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
  writeFetchState(deps.db, deps.nowIso, deps.HOLIDAY_RETRY_MS, deps.HOLIDAY_PRIMARY_SOURCE, year, {
    result: primaryError,
    now,
    refreshHours,
  });
  return fetchBackupForYear(deps, year, primaryError, conditional, { now, deadline, refreshHours });
}

export function createHolidayFetchDomain(deps) {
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
