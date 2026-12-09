/*
 * 节假日远程拉取/缓存服务工厂（3.0-B3a 参数化）。
 * 常量与远程配置在 constants.js / remote-config.js；本文件只组装 fetch/window
 * 域并暴露实例级方法。本文件不 import 旧 src/db.js / src/holiday-fetch.js。
 */
import { HttpError } from '../../../infra/errors.js';
import { moduleLogger } from '../../../infra/logger.js';
import { assertSafeUrl } from '../../tvbox/core/index.js';
import {
  MAX_ENTRIES_PER_KIND,
  MAX_YEAR,
  MIN_YEAR,
  createHolidayFetchDomain,
  createHolidayWindowDomain,
  parseDateText,
  truncateText,
  validateFetchedDocumentWithSource,
} from './shared-deps.js';
import {
  HOLIDAY_BACKUP_HOST,
  HOLIDAY_BACKUP_SOURCE,
  HOLIDAY_FETCH_TIMEOUT_MS,
  HOLIDAY_LAST_MANUAL_SETTING,
  HOLIDAY_MANUAL_COOLDOWN_MS,
  HOLIDAY_MAX_BYTES,
  HOLIDAY_MAX_REDIRECTS,
  HOLIDAY_PRIMARY_HOSTS,
  HOLIDAY_PRIMARY_SOURCE,
  HOLIDAY_REFRESH_TOTAL_MS,
  HOLIDAY_RETRY_MS,
  HOLIDAY_UA,
  HOLIDAY_WINDOW_AFTER,
  HOLIDAY_WINDOW_BEFORE,
} from '../constants.js';
import { createHolidayRemoteConfig } from '../remote-config.js';

export * from '../constants.js';

function nowIso(now = Date.now()) {
  return new Date(now).toISOString();
}

function beijingYear(now = Date.now()) {
  return new Date(Number(now) + 8 * 3600_000).getUTCFullYear();
}

export function holidayWindowYears(now = Date.now()) {
  const year = beijingYear(now);
  const years = [];
  for (let value = year - HOLIDAY_WINDOW_BEFORE; value <= year + HOLIDAY_WINDOW_AFTER; value += 1) {
    if (value >= MIN_YEAR && value <= MAX_YEAR) years.push(value);
  }
  return years;
}

function clearCache(ctx) {
  const { count } = ctx.db.prepare('SELECT COUNT(*) AS count FROM holiday_cache').get();
  ctx.db.exec('DELETE FROM holiday_cache; DELETE FROM holiday_fetch_state;');
  ctx.setSetting(HOLIDAY_LAST_MANUAL_SETTING, '');
  ctx.refreshState.lastManualAt = 0;
  ctx.bumpCacheVersion();
  return { clearedYears: Number(count) || 0 };
}

async function refreshCalendar(ctx, { year = null, now = Date.now() } = {}) {
  const years =
    year === null || year === undefined || year === '' ? holidayWindowYears(now) : [Number(year)];
  if (years.some((value) => !Number.isInteger(value) || value < MIN_YEAR || value > MAX_YEAR)) {
    throw new HttpError(400, '年份必须在 2000–2100 之间', { code: 'invalid_holiday_year' });
  }
  return ctx.windowDomain.refreshHolidayWindow({ years, trigger: 'manual', now });
}

function validateDocument(source, rawText, requestedYear) {
  return validateFetchedDocumentWithSource(HOLIDAY_PRIMARY_SOURCE, source, rawText, requestedYear);
}

function buildFetchDomain(ctx, maxSourceBytes = HOLIDAY_MAX_BYTES, fetchImpl = null) {
  return createHolidayFetchDomain(
    Object.freeze({
      ...ctx,
      fetchImpl,
      HOLIDAY_PRIMARY_SOURCE,
      HOLIDAY_BACKUP_SOURCE,
      HOLIDAY_PRIMARY_HOSTS,
      HOLIDAY_BACKUP_HOST,
      HOLIDAY_FETCH_TIMEOUT_MS,
      HOLIDAY_MAX_BYTES: maxSourceBytes,
      HOLIDAY_MAX_REDIRECTS,
      HOLIDAY_RETRY_MS,
      HOLIDAY_UA,
      nowIso,
      truncateText,
      assertSafeUrl,
      validateFetchedDocument: validateDocument,
    }),
  );
}

function buildWindowDomain(ctx, fetchDomain, options) {
  return createHolidayWindowDomain(
    Object.freeze({
      ...ctx,
      HOLIDAY_MANUAL_COOLDOWN_MS,
      HOLIDAY_REFRESH_TOTAL_MS,
      HOLIDAY_LAST_MANUAL_SETTING,
      MIN_YEAR,
      MAX_YEAR,
      MAX_ENTRIES_PER_KIND,
      LOG_MODULE: 'holiday',
      holidayLogger: options.holidayLogger,
      holidayWindowYears,
      readHolidayRemoteConfig: options.remoteConfig.read,
      nowIso,
      fetchForYear: options.injectedFetchForYear || fetchDomain.fetchForYear,
      writeCacheRow: fetchDomain.writeCacheRow,
      touchCacheChecked: fetchDomain.touchCacheChecked,
      listHolidayFetchStates: fetchDomain.listHolidayFetchStates,
      cacheRows: fetchDomain.cacheRows,
      refreshHolidayWindow: (opts) => ctx.windowDomain.refreshHolidayWindow(opts),
    }),
  );
}

function createInstanceState({ db, getSetting, setSetting }) {
  let cacheVersion = 0;
  const refreshState = {
    running: false,
    lastManualAt: 0,
    schedulerStarted: false,
    initialTimer: null,
    intervalTimer: null,
  };
  const bumpCacheVersion = () => {
    cacheVersion += 1;
  };
  return {
    cacheVersion: () => cacheVersion,
    bumpCacheVersion,
    refreshState,
    ctx: { db, getSetting, setSetting, refreshState, bumpCacheVersion },
  };
}

export function createHolidayFetchService(deps) {
  const {
    db,
    getSetting,
    setSetting,
    fetchForYear: injectedFetchForYear = null,
    fetchImpl = null,
    // 3.0 组合根传 64KiB（constants.HOLIDAY_SOURCE_RESPONSE_MAX_BYTES）；
    // 旧门面不传，保持 HOLIDAY_MAX_BYTES(1MB) 行为。
    maxSourceBytes = HOLIDAY_MAX_BYTES,
  } = deps;
  if (!db || typeof getSetting !== 'function' || typeof setSetting !== 'function') {
    throw new Error('createHolidayFetchService 需要 db/getSetting/setSetting');
  }
  const state = createInstanceState({ db, getSetting, setSetting });
  const holidayLogger = moduleLogger('holiday');
  const remoteConfig = createHolidayRemoteConfig({
    getSetting,
    setSetting,
    bumpCacheVersion: state.bumpCacheVersion,
  });
  const fetchDomain = buildFetchDomain(state.ctx, maxSourceBytes, fetchImpl);
  const windowDomain = buildWindowDomain(state.ctx, fetchDomain, {
    remoteConfig,
    injectedFetchForYear,
    holidayLogger,
  });
  state.ctx.windowDomain = windowDomain;

  return {
    getHolidayCacheVersion: state.cacheVersion,
    holidayWindowYears,
    readHolidayRemoteConfig: remoteConfig.read,
    saveHolidayRemoteConfig: remoteConfig.save,
    refreshHolidayWindow: (options) => windowDomain.refreshHolidayWindow(options),
    refreshHolidayCalendar: (options) => refreshCalendar(state.ctx, options),
    listHolidayFetchStates: fetchDomain.listHolidayFetchStates,
    readHolidayCacheSnapshot: (options) => windowDomain.readHolidayCacheSnapshot(options),
    clearHolidayRemoteCache: () => clearCache(state.ctx),
    notifyCacheCleared() {
      state.refreshState.lastManualAt = 0;
      state.bumpCacheVersion();
    },
    autoRefreshTick: (now, logger) => windowDomain.autoRefreshTick(now, logger),
    resetRefreshState() {
      state.refreshState.running = false;
      state.refreshState.lastManualAt = 0;
    },
    __test: {
      parseDateText,
      validateFetchedDocument: validateDocument,
      sourceUrls: fetchDomain.sourceUrls,
    },
  };
}
