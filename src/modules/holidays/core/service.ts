/*
 * 节假日远程拉取/缓存服务工厂（3.0-B3a 参数化）。
 * 常量与远程配置在 constants.js / remote-config.js；本文件只组装 fetch/window
 * 域并暴露实例级方法。本文件不 import 旧 src/db.js / src/holiday-fetch.js。
 */
import { HttpError } from '../../../infra/errors.js';
import { moduleLogger } from '../../../infra/logger.js';
import { assertSafeUrl } from '../../tvbox/core/index.js';
import type { PlatformDatabase } from '../../../types/db.js';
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
import type { FetchedHolidayDocument } from '../parse/index.js';
import { createHolidayRemoteConfig } from '../remote-config.js';
import type {
  HolidayRemoteConfig,
  HolidayRemoteConfigApi,
  HolidayRemoteConfigInput,
} from '../remote-config.js';
import type { HolidayFetchDomain, HolidayFetchForYearOptions } from '../fetch/index.js';
import type { HolidayFetchImpl, HolidayFetchResult } from '../fetch/document.js';
import type { HolidayFetchState } from '../fetch/state.js';
import type { HolidayWindowDomain } from '../window/index.js';
import type {
  HolidayLogger,
  HolidayRefreshOptions,
  HolidayRefreshResult,
} from '../window/refresh.js';
import type { HolidayCacheSnapshot } from '../window/snapshot.js';

export * from '../constants.js';

/** 实例刷新状态（单例；running 由 refresh 的 finally 复位）。 */
export interface HolidayRefreshState {
  running: boolean;
  lastManualAt: number;
  schedulerStarted: boolean;
  initialTimer: ReturnType<typeof setTimeout> | null;
  intervalTimer: ReturnType<typeof setInterval> | null;
}

export interface HolidayFetchServiceDeps {
  db: PlatformDatabase;
  getSetting: (key: string, fallback?: unknown) => unknown;
  setSetting: (key: string, value: string) => void;
  fetchForYear?:
    ((year: number, options: HolidayFetchForYearOptions) => Promise<HolidayFetchResult>) | null;
  fetchImpl?: HolidayFetchImpl | null;
  maxSourceBytes?: number;
}

export interface HolidayFetchService {
  getHolidayCacheVersion: () => number;
  holidayWindowYears: (now?: number) => number[];
  readHolidayRemoteConfig: () => HolidayRemoteConfig;
  saveHolidayRemoteConfig: (input?: HolidayRemoteConfigInput) => HolidayRemoteConfig;
  refreshHolidayWindow: (options?: HolidayRefreshOptions) => Promise<HolidayRefreshResult>;
  refreshHolidayCalendar: (options?: {
    year?: unknown;
    now?: number;
  }) => Promise<HolidayRefreshResult>;
  listHolidayFetchStates: () => HolidayFetchState[];
  readHolidayCacheSnapshot: (options?: { now?: number }) => HolidayCacheSnapshot;
  clearHolidayRemoteCache: () => { clearedYears: number };
  notifyCacheCleared: () => void;
  autoRefreshTick: (now?: number, logger?: HolidayLogger, signal?: AbortSignal) => Promise<void>;
  resetRefreshState: () => void;
  __test: {
    parseDateText: typeof parseDateText;
    validateFetchedDocument: typeof validateDocument;
    sourceUrls: (source: string, year: number) => string[];
  };
}

interface HolidayServiceContext {
  db: PlatformDatabase;
  getSetting: (key: string, fallback?: unknown) => unknown;
  setSetting: (key: string, value: string) => void;
  refreshState: HolidayRefreshState;
  bumpCacheVersion: () => void;
  windowDomain?: HolidayWindowDomain;
}

function nowIso(now = Date.now()): string {
  return new Date(now).toISOString();
}

function beijingYear(now = Date.now()): number {
  return new Date(Number(now) + 8 * 3600_000).getUTCFullYear();
}

export function holidayWindowYears(now = Date.now()): number[] {
  const year = beijingYear(now);
  const years = [];
  for (let value = year - HOLIDAY_WINDOW_BEFORE; value <= year + HOLIDAY_WINDOW_AFTER; value += 1) {
    if (value >= MIN_YEAR && value <= MAX_YEAR) years.push(value);
  }
  return years;
}

function requireWindowDomain(ctx: HolidayServiceContext): HolidayWindowDomain {
  // 窗口域在实例组装后回填；调用入口只在组装完成后暴露，缺失属装配异常。
  if (!ctx.windowDomain) throw new TypeError('节假日窗口域尚未装配');
  return ctx.windowDomain;
}

function clearCache(ctx: HolidayServiceContext): { clearedYears: number } {
  const row = ctx.db.prepare('SELECT COUNT(*) AS count FROM holiday_cache').get() as {
    count: number;
  };
  const count = Number(row.count);
  ctx.db.exec('DELETE FROM holiday_cache; DELETE FROM holiday_fetch_state;');
  ctx.setSetting(HOLIDAY_LAST_MANUAL_SETTING, '');
  ctx.refreshState.lastManualAt = 0;
  ctx.bumpCacheVersion();
  return { clearedYears: Number(count) || 0 };
}

async function refreshCalendar(
  ctx: HolidayServiceContext,
  { year = null, now = Date.now() }: { year?: unknown; now?: number } = {},
): Promise<HolidayRefreshResult> {
  const years =
    year === null || year === undefined || year === '' ? holidayWindowYears(now) : [Number(year)];
  if (years.some((value) => !Number.isInteger(value) || value < MIN_YEAR || value > MAX_YEAR)) {
    throw new HttpError(400, '年份必须在 2000–2100 之间', { code: 'invalid_holiday_year' });
  }
  return requireWindowDomain(ctx).refreshHolidayWindow({ years, trigger: 'manual', now });
}

function validateDocument(
  source: string,
  rawText: string,
  requestedYear: number,
): FetchedHolidayDocument {
  return validateFetchedDocumentWithSource(HOLIDAY_PRIMARY_SOURCE, source, rawText, requestedYear);
}

function buildFetchDomain(
  ctx: HolidayServiceContext,
  maxSourceBytes = HOLIDAY_MAX_BYTES,
  fetchImpl: HolidayFetchImpl | null = null,
): HolidayFetchDomain {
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

function buildWindowDomain(
  ctx: HolidayServiceContext,
  fetchDomain: HolidayFetchDomain,
  options: {
    remoteConfig: HolidayRemoteConfigApi;
    injectedFetchForYear:
      ((year: number, options: HolidayFetchForYearOptions) => Promise<HolidayFetchResult>) | null;
    holidayLogger: HolidayLogger;
  },
): HolidayWindowDomain {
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
      refreshHolidayWindow: (opts: HolidayRefreshOptions) =>
        requireWindowDomain(ctx).refreshHolidayWindow(opts),
    }),
  );
}

function createInstanceState({
  db,
  getSetting,
  setSetting,
}: {
  db: PlatformDatabase;
  getSetting: (key: string, fallback?: unknown) => unknown;
  setSetting: (key: string, value: string) => void;
}) {
  let cacheVersion = 0;
  const refreshState: HolidayRefreshState = {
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
    // 边界：ctx 形状由本文件建立，windowDomain 在组装后回填。
    ctx: { db, getSetting, setSetting, refreshState, bumpCacheVersion } as HolidayServiceContext,
  };
}

export function createHolidayFetchService(deps: HolidayFetchServiceDeps): HolidayFetchService {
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
    refreshHolidayWindow: (options = {}) => windowDomain.refreshHolidayWindow(options),
    refreshHolidayCalendar: (options) => refreshCalendar(state.ctx, options),
    listHolidayFetchStates: fetchDomain.listHolidayFetchStates,
    readHolidayCacheSnapshot: (options) => windowDomain.readHolidayCacheSnapshot(options),
    clearHolidayRemoteCache: () => clearCache(state.ctx),
    notifyCacheCleared() {
      state.refreshState.lastManualAt = 0;
      state.bumpCacheVersion();
    },
    autoRefreshTick: (now, logger, signal) => windowDomain.autoRefreshTick(now, logger, signal),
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
