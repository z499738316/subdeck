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
import { db } from './db.js';
import { getSetting, setSetting } from './db.js';
import { HttpError } from './errors.js';
import { assertSafeUrl } from './tvbox.js';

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
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;
const MAX_ENTRIES_PER_KIND = 400;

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
        { code: 'invalid_holiday_source', field: 'refreshHours' }
      );
    }
    refreshHours = value;
  }
  setSetting(HOLIDAY_REMOTE_ENABLED_SETTING, enabled ? '1' : '0');
  setSetting(HOLIDAY_REFRESH_HOURS_SETTING, String(refreshHours));
  bumpCacheVersion();
  return readHolidayRemoteConfig();
}

/* ------------------------------------------------------------------ */
/* 日期与响应校验                                                      */
/* ------------------------------------------------------------------ */

function parseDateText(value) {
  const text = String(value ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const [year, month, day] = text.split('-').map(Number);
  if (year < MIN_YEAR || year > MAX_YEAR) return null;
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day, dateText: text };
}

function truncateText(value, max) {
  return String(value ?? '').slice(0, max);
}

function invalidSchema(message) {
  const error = new Error(message);
  error.code = 'invalid_schema';
  return error;
}

function parseHolidayCnDocument(parsed, requestedYear) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw invalidSchema('顶层必须是 JSON 对象');
  }
  if (!Number.isInteger(parsed.year) || parsed.year < MIN_YEAR || parsed.year > MAX_YEAR) {
    throw invalidSchema('year 必须是 2000–2100 的整数');
  }
  if (parsed.year !== requestedYear) {
    throw invalidSchema('文件年份与请求年份不一致');
  }
  if (!Array.isArray(parsed.days)) {
    if (!('days' in parsed) && Object.keys(parsed).length === 0) {
      return { notPublished: true };
    }
    throw invalidSchema('days 必须是数组');
  }
  if (parsed.days.length === 0) throw invalidSchema('days 不能为空');
  if (parsed.days.length > MAX_ENTRIES_PER_KIND) {
    throw invalidSchema(`days 不能超过 ${MAX_ENTRIES_PER_KIND} 条`);
  }
  const records = [];
  const seen = new Map();
  for (const item of parsed.days) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw invalidSchema('days 条目必须是对象');
    }
    const date = parseDateText(item.date);
    if (!date) throw invalidSchema('日期格式非法或超出 2000–2100');
    if (Math.abs(date.year - requestedYear) > 1) {
      throw invalidSchema('日期超出请求年份前后 1 年范围');
    }
    if (typeof item.isOffDay !== 'boolean') {
      throw invalidSchema('isOffDay 必须是布尔值');
    }
    if (item.name !== undefined && typeof item.name !== 'string') {
      throw invalidSchema('name 必须是字符串');
    }
    if (seen.has(date.dateText) && seen.get(date.dateText) !== item.isOffDay) {
      throw invalidSchema('同一日期 isOffDay 冲突');
    }
    seen.set(date.dateText, item.isOffDay);
    records.push({
      date: date.dateText,
      year: date.year,
      offDay: item.isOffDay,
      name: truncateText(item.name, 100),
    });
  }
  if (!records.some((item) => item.year === requestedYear)) {
    throw invalidSchema('文件未包含请求年份的数据');
  }
  const papers = [];
  if (parsed.papers !== undefined) {
    if (!Array.isArray(parsed.papers)) {
      throw invalidSchema('papers 必须是数组');
    }
    for (const item of parsed.papers.slice(0, 20)) {
      const url = typeof item === 'string' ? item.trim() : String(item?.url || '').trim();
      if (!url) continue;
      try {
        const parsedUrl = new URL(url);
        if (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:') {
          papers.push(url.slice(0, 500));
        }
      } catch {
        /* 溯源字段非法只忽略，不阻断整份数据 */
      }
    }
  }
  return { notPublished: false, records, papers };
}

function timorKeyToDate(key, requestedYear) {
  const match = /^(\d{2})-(\d{2})$/.exec(String(key || ''));
  if (!match) return null;
  const month = Number(match[1]);
  const day = Number(match[2]);
  const dateText = `${requestedYear}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return parseDateText(dateText);
}

function parseTimorDocument(parsed, requestedYear) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw invalidSchema('顶层必须是 JSON 对象');
  }
  if (parsed.code !== 0) {
    if (parsed.code === 404 || parsed.code === '404') return { notPublished: true };
    throw invalidSchema('timor 返回 code 非 0');
  }
  if (!parsed.holiday || typeof parsed.holiday !== 'object' || Array.isArray(parsed.holiday)) {
    if (parsed.holiday === undefined || parsed.holiday === null) {
      return { notPublished: true };
    }
    throw invalidSchema('holiday 必须是对象');
  }
  const keys = Object.keys(parsed.holiday);
  if (keys.length === 0) return { notPublished: true };
  const records = [];
  const seen = new Map();
  for (const key of keys) {
    const item = parsed.holiday[key];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw invalidSchema('holiday 条目必须是对象');
    }
    if (typeof item.holiday !== 'boolean') {
      throw invalidSchema('holiday 必须是布尔值');
    }
    const date = timorKeyToDate(key, requestedYear);
    if (!date) throw invalidSchema('日期键必须是 MM-DD');
    if (item.date !== undefined) {
      const declared = parseDateText(item.date);
      if (!declared || declared.dateText !== date.dateText) {
        throw invalidSchema('date 与日期键不一致');
      }
    }
    if (item.name !== undefined && typeof item.name !== 'string') {
      throw invalidSchema('name 必须是字符串');
    }
    if (seen.has(date.dateText) && seen.get(date.dateText) !== item.holiday) {
      throw invalidSchema('同一日期 holiday 冲突');
    }
    seen.set(date.dateText, item.holiday);
    records.push({
      date: date.dateText,
      year: date.year,
      offDay: item.holiday,
      name: truncateText(item.name, 100),
    });
  }
  if (!records.some((item) => item.year === requestedYear)) {
    throw invalidSchema('文件未包含请求年份的数据');
  }
  return { notPublished: false, records, papers: [] };
}

function validateFetchedDocument(source, rawText, requestedYear) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw invalidSchema('响应不是合法 JSON');
  }
  return source === HOLIDAY_PRIMARY_SOURCE
    ? parseHolidayCnDocument(parsed, requestedYear)
    : parseTimorDocument(parsed, requestedYear);
}

/* ------------------------------------------------------------------ */
/* 网络抓取                                                            */
/* ------------------------------------------------------------------ */

function sourceUrls(source, year) {
  if (source === HOLIDAY_PRIMARY_SOURCE) {
    return [
      `https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/${year}.json`,
      `https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/${year}.json`,
    ];
  }
  return [`https://timor.tech/api/holiday/year/${year}`];
}

function allowedHosts(source) {
  return source === HOLIDAY_PRIMARY_SOURCE ? HOLIDAY_PRIMARY_HOSTS : [HOLIDAY_BACKUP_HOST];
}

function checkSourceUrl(value, source, { redirected = false } = {}) {
  let parsed;
  try {
    parsed = new URL(String(value));
  } catch {
    return { error: redirected ? 'blocked_redirect' : 'blocked_host' };
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    !allowedHosts(source).includes(host)
  ) {
    return { error: redirected ? 'blocked_redirect' : 'blocked_host' };
  }
  return { url: parsed, host };
}

function classifySafeUrlFailure(err) {
  const message = String(err?.message || '');
  if (message.includes('内网') || message.includes('本地网络')) return 'blocked_private';
  if (message.includes('无法解析')) return 'dns';
  return 'invalid_url';
}

async function readResponseLimited(response) {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > HOLIDAY_MAX_BYTES) {
    if (response.body) await response.body.cancel().catch(() => {});
    return { tooLarge: true, buffer: null };
  }
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    return { tooLarge: buffer.length > HOLIDAY_MAX_BYTES, buffer };
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total > HOLIDAY_MAX_BYTES) {
        await reader.cancel().catch(() => {});
        return { tooLarge: true, buffer: null };
      }
      chunks.push(chunk);
    }
  } finally {
    if (typeof reader.releaseLock === 'function') reader.releaseLock();
  }
  return { tooLarge: false, buffer: Buffer.concat(chunks) };
}

function failure(code, { httpStatus = 0, host = '', durationMs = 0, bytes = 0, notPublished = false } = {}) {
  return { ok: false, code, httpStatus, host, durationMs, bytes, notPublished };
}

async function fetchHolidayDocument(source, url, year, { now, deadline, cacheRow = null }) {
  const started = Date.now();
  let target;
  try {
    target = await assertSafeUrl(url, { allowPrivate: false });
  } catch (err) {
    const code = classifySafeUrlFailure(err);
    return failure(code, { host: safeHostFromUrl(url), durationMs: Date.now() - started });
  }

  let current = target;
  let currentHost = current.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  for (let redirect = 0; redirect <= HOLIDAY_MAX_REDIRECTS; redirect += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return failure('timeout', { host: currentHost, durationMs: Date.now() - started });
    }
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      Math.min(HOLIDAY_FETCH_TIMEOUT_MS, remaining)
    );
    let response;
    const conditionalHeaders = {};
    if (cacheRow && cacheRow.source === source) {
      if (cacheRow.etag) conditionalHeaders['if-none-match'] = cacheRow.etag;
      if (cacheRow.last_modified) {
        conditionalHeaders['if-modified-since'] = cacheRow.last_modified;
      }
    }
    try {
      response = await fetch(current.href, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'user-agent': HOLIDAY_UA,
          accept: 'application/json',
          ...conditionalHeaders,
        },
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const code = err?.name === 'AbortError' ? 'timeout' : 'connect';
      return failure(code, { host: currentHost, durationMs: Date.now() - started });
    } finally {
      clearTimeout(timer);
    }

    if (response.status === 304) {
      if (response.body) await response.body.cancel().catch(() => {});
      if (!cacheRow || cacheRow.source !== source) {
        return failure('http_error', {
          httpStatus: 304,
          host: currentHost,
          durationMs: Date.now() - started,
        });
      }
      return {
        ok: true,
        notModified: true,
        code: '',
        source,
        year,
        host: currentHost,
        records: [],
        papers: [],
        httpStatus: 304,
        durationMs: Date.now() - started,
        bytes: 0,
        etag: truncateText(response.headers.get('etag') || cacheRow.etag, 200),
        lastModified: truncateText(
          response.headers.get('last-modified') || cacheRow.last_modified,
          100
        ),
      };
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (response.body) await response.body.cancel().catch(() => {});
      if (redirect >= HOLIDAY_MAX_REDIRECTS) {
        return failure('redirects', {
          httpStatus: response.status,
          host: currentHost,
          durationMs: Date.now() - started,
        });
      }
      const location = response.headers.get('location');
      if (!location) {
        return failure('blocked_redirect', {
          httpStatus: response.status,
          host: currentHost,
          durationMs: Date.now() - started,
        });
      }
      let nextUrl;
      try {
        nextUrl = new URL(location, current).href;
      } catch {
        return failure('blocked_redirect', {
          httpStatus: response.status,
          host: currentHost,
          durationMs: Date.now() - started,
        });
      }
      const checked = checkSourceUrl(nextUrl, source, { redirected: true });
      if (checked.error) {
        return failure(checked.error, {
          httpStatus: response.status,
          host: currentHost,
          durationMs: Date.now() - started,
        });
      }
      try {
        current = await assertSafeUrl(checked.url.href, { allowPrivate: false });
      } catch (err) {
        return failure(classifySafeUrlFailure(err), {
          httpStatus: response.status,
          host: checked.host,
          durationMs: Date.now() - started,
        });
      }
      currentHost = checked.host;
      continue;
    }

    if (response.status === 404) {
      if (response.body) await response.body.cancel().catch(() => {});
      return failure('not_published', {
        httpStatus: 404,
        host: currentHost,
        durationMs: Date.now() - started,
        notPublished: true,
      });
    }
    if (response.status < 200 || response.status >= 300) {
      if (response.body) await response.body.cancel().catch(() => {});
      return failure('http_error', {
        httpStatus: response.status,
        host: currentHost,
        durationMs: Date.now() - started,
      });
    }

    const limited = await readResponseLimited(response);
    if (limited.tooLarge) {
      return failure('payload_too_large', {
        httpStatus: response.status,
        host: currentHost,
        durationMs: Date.now() - started,
      });
    }
    const rawBytes = limited.buffer.length;
    const rawText = limited.buffer.toString('utf8');
    if (!rawText.trim()) {
      if (response.body) await response.body.cancel().catch(() => {});
      return failure('not_published', {
        httpStatus: response.status,
        host: currentHost,
        durationMs: Date.now() - started,
        bytes: rawBytes,
        notPublished: true,
      });
    }
    let document;
    try {
      document = validateFetchedDocument(source, rawText, year);
    } catch (err) {
      return failure(err.code === 'invalid_schema' ? 'invalid_schema' : 'invalid_json', {
        httpStatus: response.status,
        host: currentHost,
        durationMs: Date.now() - started,
        bytes: rawBytes,
      });
    }
    if (document.notPublished) {
      return failure('not_published', {
        httpStatus: response.status,
        host: currentHost,
        durationMs: Date.now() - started,
        bytes: rawBytes,
        notPublished: true,
      });
    }
    return {
      ok: true,
      code: '',
      source,
      year,
      host: currentHost,
      records: document.records,
      papers: document.papers,
      httpStatus: response.status,
      durationMs: Date.now() - started,
      bytes: rawBytes,
      etag: truncateText(response.headers.get('etag'), 200),
      lastModified: truncateText(response.headers.get('last-modified'), 100),
    };
  }
  return failure('redirects', { host: currentHost, durationMs: Date.now() - started });
}

function safeHostFromUrl(value) {
  try {
    return new URL(String(value)).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function entryCount(records) {
  let holidays = 0;
  let workdays = 0;
  for (const item of records) {
    if (item.offDay) holidays += 1;
    else workdays += 1;
  }
  return { holidays, workdays };
}

function writeFetchState(source, year, result, { now, refreshHours }) {
  const row = db
    .prepare('SELECT * FROM holiday_fetch_state WHERE source = ? AND year = ?')
    .get(source, year);
  const consecutive = result.ok ? 0 : Number(row?.consecutive_failures || 0) + 1;
  let nextRetryAt = null;
  if (!result.ok) {
    nextRetryAt = nowIso(
      result.notPublished ? now + refreshHours * 3600_000 : now + HOLIDAY_RETRY_MS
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
       consecutive_failures = excluded.consecutive_failures`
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
    consecutive
  );
}

function cacheRows(year) {
  return db
    .prepare('SELECT * FROM holiday_cache WHERE year = ?')
    .get(Number(year));
}

function writeCacheRow({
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
}) {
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
       warnings_json = excluded.warnings_json`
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
    JSON.stringify(warnings || [])
  );
  bumpCacheVersion();
}

/** 304：只延长新鲜期，不重写放假/补班数据。 */
function touchCacheChecked(year, now, result) {
  db.prepare(
    `UPDATE holiday_cache
        SET checked_at = ?, status = 'ok', etag = ?, last_modified = ?
      WHERE year = ? AND status != 'conflict'`
  ).run(nowIso(now), String(result.etag || ''), String(result.lastModified || ''), Number(year));
  bumpCacheVersion();
}

async function fetchForYear(year, { now, deadline, refreshHours }) {
  const cacheRow = cacheRows(year);
  const conditional =
    cacheRow && cacheRow.status !== 'conflict' ? cacheRow : null;
  let primaryError = null;
  let primaryResult = null;
  for (const url of sourceUrls(HOLIDAY_PRIMARY_SOURCE, year)) {
    const result = await fetchHolidayDocument(HOLIDAY_PRIMARY_SOURCE, url, year, {
      now,
      deadline,
      cacheRow: conditional,
    });
    if (result.ok || result.notPublished) {
      primaryResult = result;
      break;
    }
    primaryError = result;
  }
  if (primaryResult) {
    writeFetchState(HOLIDAY_PRIMARY_SOURCE, year, primaryResult, { now, refreshHours });
    return { ...primaryResult, requestedYear: year };
  }
  writeFetchState(HOLIDAY_PRIMARY_SOURCE, year, primaryError, { now, refreshHours });

  let backupError = null;
  for (const url of sourceUrls(HOLIDAY_BACKUP_SOURCE, year)) {
    const result = await fetchHolidayDocument(HOLIDAY_BACKUP_SOURCE, url, year, {
      now,
      deadline,
      cacheRow: conditional,
    });
    if (result.ok || result.notPublished) {
      writeFetchState(HOLIDAY_BACKUP_SOURCE, year, result, { now, refreshHours });
      if (result.notPublished && primaryError && !primaryError.notPublished) {
        backupError = result;
        break;
      }
      return { ...result, requestedYear: year, primaryError };
    }
    backupError = result;
  }
  writeFetchState(HOLIDAY_BACKUP_SOURCE, year, backupError, { now, refreshHours });
  // 主源是真实错误（超时/500/校验失败）而备用源只是 404 时，不能用
  // “未发布”掩盖主源故障：保留主源错误码与 host，前端才能展示真实原因。
  if (backupError?.notPublished && primaryError && !primaryError.notPublished) {
    return { ...primaryError, requestedYear: year, primaryError, backupError };
  }
  return { ...backupError, requestedYear: year, primaryError };
}

function logRefreshResult(result) {
  const fields = [
    `source=${result.source || (result.ok ? 'unknown' : 'unknown')}`,
    `year=${result.requestedYear ?? result.year ?? ''}`,
    `status=${result.ok ? 'ok' : result.notPublished ? 'not_published' : 'error'}`,
    `http=${Number(result.httpStatus) || 0}`,
    `durationMs=${Number(result.durationMs) || 0}`,
    `bytes=${Number(result.bytes) || 0}`,
    `entries=${(result.records || []).length}`,
    `error=${result.code || ''}`,
    `host=${result.host || ''}`,
  ];
  console.info(`[holiday] ${fields.join(' ')}`);
}

/**
 * 拉取指定年份并写入缓存。years 固定来自窗口；触发者只影响错误语义与重试，
 * 不改变校验/回退逻辑。返回逐年份结果，整体 HTTP 仍为 200（部分失败）。
 */
export async function refreshHolidayWindow({
  years = holidayWindowYears(),
  trigger = 'manual',
  now = Date.now(),
} = {}) {
  const config = readHolidayRemoteConfig();
  if (!config.enabled) {
    throw new HttpError(409, '远程节假日拉取已关闭', { code: 'remote_disabled' });
  }
  const requested = [...new Set(years.map(Number))]
    .filter((year) => Number.isInteger(year) && year >= MIN_YEAR && year <= MAX_YEAR)
    .sort((a, b) => a - b);
  if (!requested.length) {
    throw new HttpError(400, '没有需要刷新的年份', { code: 'invalid_holiday_year' });
  }
  if (refreshState.running) {
    if (trigger === 'manual') {
      throw new HttpError(409, '已有刷新任务进行中', { code: 'refresh_in_progress' });
    }
    return { skipped: true, results: [], years: requested };
  }
  if (trigger === 'manual') {
    const stored = Date.parse(config.lastManualRefreshAt) || 0;
    const last = Math.max(stored, refreshState.lastManualAt);
    const waitMs = HOLIDAY_MANUAL_COOLDOWN_MS - (now - last);
    if (last && waitMs > 0) {
      throw new HttpError(429, `刷新过于频繁，请 ${Math.ceil(waitMs / 1000)} 秒后重试`, {
        code: 'refresh_too_frequent',
        retryAfterSeconds: Math.ceil(waitMs / 1000),
      });
    }
    refreshState.lastManualAt = now;
    setSetting(HOLIDAY_LAST_MANUAL_SETTING, nowIso(now));
  }

  refreshState.running = true;
  const deadline = now + HOLIDAY_REFRESH_TOTAL_MS;
  try {
    const fetched = await Promise.all(
      requested.map((year) =>
        fetchForYear(year, { now, deadline, refreshHours: config.refreshHours })
      )
    );
    for (const result of fetched) logRefreshResult(result);

    // 跨年冲突检测：同一天在两个年份文件里 offDay 相反时，该日期所属年份
    // 的远程数据整体作废；不做猜测、不静默纠正。
    const byDate = new Map();
    const conflictYears = new Set();
    for (const result of fetched) {
      if (!result.ok) continue;
      for (const record of result.records) {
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

    const successful = new Map(
      fetched.filter((result) => result.ok).map((result) => [result.requestedYear, result])
    );
    for (const result of fetched) {
      if (result.ok && result.notModified) {
        touchCacheChecked(result.requestedYear, now, result);
      }
    }
    const entriesByYear = new Map();
    for (const result of fetched) {
      if (!result.ok) continue;
      const own = entriesByYear.get(result.requestedYear) || {
        holidays: new Set(),
        workdays: new Set(),
        sourceYears: new Set(),
        papers: new Set(),
        entries: 0,
        payloadBytes: 0,
        etag: '',
        lastModified: '',
      };
      for (const record of result.records) {
        if (record.year !== result.requestedYear) continue;
        if (record.offDay) own.holidays.add(record.date);
        else own.workdays.add(record.date);
        own.sourceYears.add(result.requestedYear);
        own.entries += 1;
      }
      own.payloadBytes += Number(result.bytes) || 0;
      if (!own.etag) own.etag = result.etag || '';
      if (!own.lastModified) own.lastModified = result.lastModified || '';
      for (const paper of result.papers || []) own.papers.add(paper);
      entriesByYear.set(result.requestedYear, own);

      // 跨年文件里属于同一年份的日期也计入 source_years / entries，但只有
      // 该年份自己的文件成功时才允许写缓存，避免用一天数据替换全年。
      for (const record of result.records) {
        if (record.year === result.requestedYear) continue;
        const target = entriesByYear.get(record.year);
        if (!target || !successful.has(record.year)) continue;
        target.sourceYears.add(result.requestedYear);
        target.entries += 1;
      }
    }

    for (const [year, own] of entriesByYear) {
      if (conflictYears.has(year)) continue;
      const successfulResult = successful.get(year);
      if (!successfulResult) continue;
      if (own.holidays.size + own.workdays.size === 0) continue;
      if (own.holidays.size > MAX_ENTRIES_PER_KIND || own.workdays.size > MAX_ENTRIES_PER_KIND) {
        continue;
      }
      writeCacheRow({
        year,
        source: successfulResult.source,
        sourceYears: [...own.sourceYears].sort((a, b) => a - b),
        holidays: [...own.holidays],
        workdays: [...own.workdays],
        fetchedAt: nowIso(now),
        checkedAt: nowIso(now),
        etag: own.etag,
        lastModified: own.lastModified,
        entries: own.entries,
        payloadBytes: own.payloadBytes,
        papers: [...own.papers],
        status: 'ok',
        warnings: [],
      });
    }
    for (const year of conflictYears) {
      if (!requested.includes(year) && !successful.has(year)) continue;
      const source = successful.get(year)?.source || successful.get(requested[0])?.source || 'unknown';
      writeCacheRow({
        year,
        source,
        sourceYears: requested.filter((value) => fetched.some(
          (result) => result.ok && result.requestedYear === value && result.records.some(
            (record) => record.year === year
          )
        )),
        holidays: [],
        workdays: [],
        fetchedAt: nowIso(now),
        checkedAt: nowIso(now),
        status: 'conflict',
        warnings: ['跨年文件对同一天给出相反的放假/补班结论，已回退内置表'],
      });
    }

    const results = fetched.map((result) => {
      const status = conflictYears.has(result.requestedYear)
        ? 'conflict'
        : result.ok
          ? 'success'
          : result.notPublished
            ? 'not_published'
            : 'error';
      return {
        year: result.requestedYear,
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
      refreshedAt: nowIso(now),
      trigger,
    };
  } finally {
    refreshState.running = false;
  }
}

/** 手动刷新：60 秒限频、并发 409、总超时 30 秒在 refreshHolidayWindow 内处理。 */
export async function refreshHolidayCalendar({ year = null, now = Date.now() } = {}) {
  const years =
    year === null || year === undefined || year === ''
      ? holidayWindowYears(now)
      : [Number(year)];
  if (years.some((value) => !Number.isInteger(value) || value < MIN_YEAR || value > MAX_YEAR)) {
    throw new HttpError(400, '年份必须在 2000–2100 之间', { code: 'invalid_holiday_year' });
  }
  return refreshHolidayWindow({ years, trigger: 'manual', now });
}

/* ------------------------------------------------------------------ */
/* 缓存读取（只读，求值路径唯一入口）                                  */
/* ------------------------------------------------------------------ */

function parseJsonArray(value) {
  try {
    const parsed = JSON.parse(String(value ?? '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * 读取本地快照。总开关关闭时 rows 为空（缓存保留在 rawRows 供管理端展示，
 * 但不参与求值）。永远不发起网络。
 * 返回 rows: Map<year, {holidays:Set, workdays:Set, status, ...}>。
 */
export function readHolidayCacheSnapshot({ now = Date.now() } = {}) {
  const config = readHolidayRemoteConfig();
  const snapshot = {
    enabled: config.enabled,
    refreshHours: config.refreshHours,
    lastManualRefreshAt: config.lastManualRefreshAt,
    rows: new Map(),
    conflictYears: new Set(),
    rawRows: new Map(),
  };
  if (!config.enabled) {
    // 关闭远程拉取仍保留并展示缓存原貌（只读），但不参与求值。
    const cached = db.prepare('SELECT * FROM holiday_cache ORDER BY year ASC').all();
    for (const row of cached) {
      const year = Number(row.year);
      snapshot.rawRows.set(year, {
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
      });
      if (String(row.status) === 'conflict') snapshot.conflictYears.add(year);
    }
    return snapshot;
  }
  const rows = db
    .prepare('SELECT * FROM holiday_cache ORDER BY year ASC')
    .all();
  for (const row of rows) {
    const year = Number(row.year);
    const raw = {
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
    snapshot.rawRows.set(year, raw);
    if (raw.status === 'conflict') {
      snapshot.conflictYears.add(year);
      continue;
    }
    const fetched = Date.parse(raw.fetchedAt) || 0;
    const checked = Date.parse(raw.checkedAt) || 0;
    const age = now - fetched;
    // 304 只更新 checked_at；以最近一次成功核对时间计算新鲜度，
    // 但 UI 的「最近更新」仍展示 fetched_at。
    const freshBase = Math.max(fetched, checked);
    const fresh = freshBase > 0 && now - freshBase <= config.refreshHours * 3600_000;
    snapshot.rows.set(year, {
      ...raw,
      status: fresh ? 'fresh' : 'stale',
      ageMs: fetched > 0 ? Math.max(0, age) : null,
    });
  }
  return snapshot;
}

export function listHolidayFetchStates() {
  const rows = db
    .prepare('SELECT * FROM holiday_fetch_state ORDER BY year ASC, source ASC')
    .all();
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

async function autoRefreshTick(now = Date.now()) {
  const config = readHolidayRemoteConfig();
  if (!config.enabled || refreshState.running) return;
  const states = listHolidayFetchStates();
  const stateByKey = new Map(states.map((row) => [`${row.source}|${row.year}`, row]));
  const latestAttemptByYear = new Map();
  for (const row of states) {
    const current = latestAttemptByYear.get(row.year);
    const at = Date.parse(row.lastAttemptAt) || 0;
    if (!current || at > current.at) latestAttemptByYear.set(row.year, { at, row });
  }
  const due = [];
  for (const year of holidayWindowYears(now)) {
    const cache = cacheRows(year);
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
      now - recentAttempt.at < HOLIDAY_RETRY_MS &&
      recentAttempt.row.lastErrorCode &&
      recentAttempt.row.lastErrorCode !== 'not_published'
    ) {
      continue;
    }
    due.push(year);
  }
  if (!due.length) return;
  try {
    await refreshHolidayWindow({ years: due, trigger: 'auto', now });
  } catch (err) {
    // 后台失败只记录脱敏原因，不影响服务运行。
    console.warn(`[holiday] 自动刷新失败：${err?.code || err?.message || 'unknown'}`);
  }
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
