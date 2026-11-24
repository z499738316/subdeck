/*
 * 节假日远程拉取/缓存实现（S6-6b-3 自 src/holiday-fetch.js 整迁，owner=src/holiday-fetch.js）。
 * 常量、readHolidayRemoteConfig/saveHolidayRemoteConfig、refreshState/cacheVersion 单例、
 * 刷新编排、清缓存、调度与 __holidayFetchTest 均在本文件；parse/fetch/window 私有目录
 * 只经 ./shared-deps.js 引用，本目录不反向 import 根门面。
 */

/*
 * 1.30.0 · 中国法定节假日远程拉取与缓存（H）
 *
 * 设计边界：
 * - 表达式求值、保存、试算、统计与 AI 请求只读取 SQLite 快照，绝不调用本模块
 *   的网络函数；只有手动刷新与后台计划任务会发起外部请求。
 * - 固定 HTTPS + host 白名单（holiday-cn 的 jsDelivr / GitHub raw，备用
 *   timor.tech），逐跳 SSRF、10s 超时、1MB 上限、最多 3 次重定向；不携带
 *   Cookie / Authorization。
 * - 响应必须整体校验通过才写缓存；任何一条非法、空数据、跨年冲突都整份拒绝，
 *   不写部分结果，不静默纠错。
 * - 失败只记录脱敏错误码与 host，禁止把响应原文、完整 URL、请求头写入日志。
 */
import { db, getSetting, setSetting } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { assertSafeUrl } from '../../../tvbox.js';
import { moduleLogger } from '../../../infra/logger.js';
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

export const HOLIDAY_PRIMARY_SOURCE = 'holiday-cn';
export const HOLIDAY_BACKUP_SOURCE = 'timor';
export const HOLIDAY_PRIMARY_HOSTS = ['cdn.jsdelivr.net', 'raw.githubusercontent.com'];
export const HOLIDAY_BACKUP_HOST = 'timor.tech';
export const HOLIDAY_FETCH_TIMEOUT_MS = 10_000;
export const HOLIDAY_MAX_BYTES = 1024 * 1024;
export const HOLIDAY_MAX_REDIRECTS = 3;
export const HOLIDAY_REFRESH_HOURS_DEFAULT = 24;
export const HOLIDAY_REFRESH_HOURS_MIN = 6;
export const HOLIDAY_REFRESH_HOURS_MAX = 168;
export const HOLIDAY_MANUAL_COOLDOWN_MS = 60_000;
export const HOLIDAY_REFRESH_TOTAL_MS = 30_000;
export const HOLIDAY_RETRY_MS = 60 * 60 * 1000;
export const HOLIDAY_WINDOW_BEFORE = 1;
export const HOLIDAY_WINDOW_AFTER = 2;
export const HOLIDAY_REMOTE_ENABLED_SETTING = 'ai_holiday_remote_enabled';
export const HOLIDAY_REFRESH_HOURS_SETTING = 'ai_holiday_refresh_hours';
export const HOLIDAY_LAST_MANUAL_SETTING = 'ai_holiday_last_manual_refresh_at';
export const HOLIDAY_UA = 'Sub-Deck-HolidayFetcher/1.0';

const refreshState = {
  running: false,
  lastManualAt: 0,
  schedulerStarted: false,
  initialTimer: null,
  intervalTimer: null,
};

/* 数据版本号：写缓存/清缓存/改配置时递增，供求值层做内存快照失效。 */
let cacheVersion = 0;
export function getHolidayCacheVersion() {
  return cacheVersion;
}
function bumpCacheVersion() {
  cacheVersion += 1;
}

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

/* ------------------------------------------------------------------ */
/* 设置                                                                */
/* ------------------------------------------------------------------ */

export function readHolidayRemoteConfig() {
  const rawEnabled = String(getSetting(HOLIDAY_REMOTE_ENABLED_SETTING, '1') ?? '1');
  const enabled = rawEnabled !== '0';
  const rawHours = Number(getSetting(HOLIDAY_REFRESH_HOURS_SETTING, HOLIDAY_REFRESH_HOURS_DEFAULT));
  const refreshHours =
    Number.isInteger(rawHours) &&
    rawHours >= HOLIDAY_REFRESH_HOURS_MIN &&
    rawHours <= HOLIDAY_REFRESH_HOURS_MAX
      ? rawHours
      : HOLIDAY_REFRESH_HOURS_DEFAULT;
  return {
    enabled,
    refreshHours,
    lastManualRefreshAt: String(getSetting(HOLIDAY_LAST_MANUAL_SETTING, '') || ''),
  };
}

export function saveHolidayRemoteConfig(input = {}) {
  const current = readHolidayRemoteConfig();
  let enabled = current.enabled;
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') {
      throw new HttpError(400, '远程拉取开关必须是布尔值', {
        code: 'invalid_holiday_source',
        field: 'enabled',
      });
    }
    enabled = input.enabled;
  }
  let refreshHours = current.refreshHours;
  if (input.refreshHours !== undefined) {
    const value = Number(input.refreshHours);
    if (
      !Number.isInteger(value) ||
      value < HOLIDAY_REFRESH_HOURS_MIN ||
      value > HOLIDAY_REFRESH_HOURS_MAX
    ) {
      throw new HttpError(
        400,
        `刷新间隔必须是 ${HOLIDAY_REFRESH_HOURS_MIN}–${HOLIDAY_REFRESH_HOURS_MAX} 小时的整数`,
        { code: 'invalid_holiday_source', field: 'refreshHours' },
      );
    }
    refreshHours = value;
  }
  setSetting(HOLIDAY_REMOTE_ENABLED_SETTING, enabled ? '1' : '0');
  setSetting(HOLIDAY_REFRESH_HOURS_SETTING, String(refreshHours));
  bumpCacheVersion();
  return readHolidayRemoteConfig();
}

function validateFetchedDocument(source, rawText, requestedYear) {
  return validateFetchedDocumentWithSource(HOLIDAY_PRIMARY_SOURCE, source, rawText, requestedYear);
}

// 只记来源/年份/状态/计数/错误码/host，不记完整 URL
const LOG_MODULE = 'holiday';
const holidayLogger = moduleLogger(LOG_MODULE);

const holidayFetch = createHolidayFetchDomain(
  Object.freeze({
    HOLIDAY_PRIMARY_SOURCE,
    HOLIDAY_BACKUP_SOURCE,
    HOLIDAY_PRIMARY_HOSTS,
    HOLIDAY_BACKUP_HOST,
    HOLIDAY_FETCH_TIMEOUT_MS,
    HOLIDAY_MAX_BYTES,
    HOLIDAY_MAX_REDIRECTS,
    HOLIDAY_RETRY_MS,
    HOLIDAY_UA,
    nowIso,
    bumpCacheVersion,
    truncateText,
    assertSafeUrl,
    validateFetchedDocument,
  }),
);

const holidayWindow = createHolidayWindowDomain(
  Object.freeze({
    HOLIDAY_MANUAL_COOLDOWN_MS,
    HOLIDAY_REFRESH_TOTAL_MS,
    HOLIDAY_LAST_MANUAL_SETTING,
    MIN_YEAR,
    MAX_YEAR,
    MAX_ENTRIES_PER_KIND,
    LOG_MODULE,
    holidayLogger,
    refreshState,
    holidayWindowYears,
    readHolidayRemoteConfig,
    setSetting,
    nowIso,
    fetchForYear: holidayFetch.fetchForYear,
    writeCacheRow: holidayFetch.writeCacheRow,
    touchCacheChecked: holidayFetch.touchCacheChecked,
    listHolidayFetchStates: holidayFetch.listHolidayFetchStates,
    cacheRows: holidayFetch.cacheRows,
    refreshHolidayWindow,
  }),
);

const { listHolidayFetchStates, sourceUrls } = holidayFetch;

/**
 * 拉取指定年份并写入缓存。years 固定来自窗口；触发者只影响错误语义与重试，
 * 不改变校验/回退逻辑。返回逐年份结果，整体 HTTP 仍为 200（部分失败）。
 */
export async function refreshHolidayWindow({
  years = holidayWindowYears(),
  trigger = 'manual',
  now = Date.now(),
  logger = holidayLogger,
} = {}) {
  return holidayWindow.refreshHolidayWindow({ years, trigger, now, logger });
}

/** 手动刷新：60 秒限频、并发 409、总超时 30 秒在 refreshHolidayWindow 内处理。 */
export async function refreshHolidayCalendar({ year = null, now = Date.now() } = {}) {
  const years =
    year === null || year === undefined || year === '' ? holidayWindowYears(now) : [Number(year)];
  if (years.some((value) => !Number.isInteger(value) || value < MIN_YEAR || value > MAX_YEAR)) {
    throw new HttpError(400, '年份必须在 2000–2100 之间', { code: 'invalid_holiday_year' });
  }
  return refreshHolidayWindow({ years, trigger: 'manual', now });
}

export { listHolidayFetchStates };

export function readHolidayCacheSnapshot({ now = Date.now() } = {}) {
  return holidayWindow.readHolidayCacheSnapshot({ now });
}

/* ------------------------------------------------------------------ */
/* 清除缓存                                                            */
/* ------------------------------------------------------------------ */

export function clearHolidayRemoteCache() {
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM holiday_cache').get();
  db.exec('DELETE FROM holiday_cache; DELETE FROM holiday_fetch_state;');
  setSetting(HOLIDAY_LAST_MANUAL_SETTING, '');
  refreshState.lastManualAt = 0;
  bumpCacheVersion();
  return { clearedYears: Number(count) || 0 };
}

/* ------------------------------------------------------------------ */
/* 后台计划任务                                                        */
/* ------------------------------------------------------------------ */

async function autoRefreshTick(now = Date.now(), logger = holidayLogger) {
  return holidayWindow.autoRefreshTick(now, logger);
}

export function startHolidayRefreshScheduler() {
  if (refreshState.schedulerStarted) return;
  // 测试/离线环境显式关闭调度，避免单元测试向外部 host 发请求。
  if (process.env.SUB_DECK_HOLIDAY_SCHEDULER === '0') return;
  refreshState.schedulerStarted = true;
  // 启动后 5 秒再拉取，不阻塞 /health 与登录；之后每 60 秒检查是否有
  // 年份过期或到达重试时间（刷新间隔默认 24h）。
  refreshState.initialTimer = setTimeout(() => {
    refreshState.initialTimer = null;
    void autoRefreshTick();
  }, 5_000);
  refreshState.initialTimer.unref?.();
  refreshState.intervalTimer = setInterval(() => {
    void autoRefreshTick();
  }, 60_000);
  refreshState.intervalTimer.unref?.();
}

export function stopHolidayRefreshScheduler() {
  if (refreshState.initialTimer) clearTimeout(refreshState.initialTimer);
  if (refreshState.intervalTimer) clearInterval(refreshState.intervalTimer);
  refreshState.initialTimer = null;
  refreshState.intervalTimer = null;
  refreshState.schedulerStarted = false;
}

export const __holidayFetchTest = {
  parseDateText,
  validateFetchedDocument,
  sourceUrls,
  autoRefreshTick,
  resetState() {
    refreshState.running = false;
    refreshState.lastManualAt = 0;
  },
};
