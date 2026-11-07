/**
 * D11：家庭服务入口与只读状态页。
 *
 * 服务 URL 整体加密保存；列表只输出 host（含端口），历史只保存状态、
 * HTTP 状态码与耗时。探测始终是只读 GET，不发送 Cookie / Authorization /
 * 自定义请求头；云元数据地址（尤其 169.254.169.254）即使开启
 * allow_private 也永远阻断。
 */
import { db, deleteSetting, getSetting, setSetting } from './db.js';
import {
  decryptSecret,
  encryptSecret,
  maskSecret,
  randomToken,
  safeEqual,
} from './crypto.js';
import { HttpError } from './errors.js';
import { assertSafeUrl } from './tvbox.js';

export const FAMILY_INTERVAL_MIN = 60;
export const FAMILY_INTERVAL_MAX = 3600;
export const FAMILY_INTERVAL_DEFAULT = 300;
export const FAMILY_HISTORY_LIMIT = 100;
export const FAMILY_HISTORY_DAYS = 30;
export const FAMILY_CHECK_TIMEOUT_MS = 5000;
export const FAMILY_CHECK_MAX_BYTES = 64 * 1024;
export const FAMILY_CHECK_MAX_REDIRECTS = 3;
export const FAMILY_CHECK_CONCURRENCY = 5;
export const FAMILY_CHECK_ALL_COOLDOWN_MS = 60 * 1000;
export const FAMILY_NAME_MAX = 60;
export const FAMILY_GROUP_MAX = 40;
export const FAMILY_URL_MAX = 1000;
export const FAMILY_STATUSES = ['online', 'auth', 'error', 'offline', 'unknown'];
export const FAMILY_STATUS_LABELS = {
  online: '在线',
  auth: '需登录',
  error: '异常',
  offline: '离线',
  unknown: '未检查',
};

const PROBE_ENABLED_KEY = 'family_probe_enabled';
const STATUS_PAGE_ENABLED_KEY = 'family_status_page_enabled';
const STATUS_PAGE_SLUG_KEY = 'family_status_page_slug';
const STATUS_PAGE_TOKEN_KEY = 'family_status_page_token_cipher';
const STATUS_PAGE_DEFAULT_SLUG = 'family';
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/* 云元数据地址：任何 allow_private 设置都不能放行。 */
const METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'fd00:ec2::254',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
]);

let lastManualCheckAllAt = 0;
let schedulerTimer = null;
let dueRunInFlight = false;

function nowIso() {
  return new Date().toISOString();
}

function startOfDaysAgo(days) {
  return new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
}

function normalizeInterval(value, fallback = FAMILY_INTERVAL_DEFAULT) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num)) return fallback;
  if (num < FAMILY_INTERVAL_MIN || num > FAMILY_INTERVAL_MAX) return fallback;
  return num;
}

function hostOf(url) {
  try {
    return new URL(String(url)).host || '';
  } catch {
    return '';
  }
}

/** 去掉 IPv6 方括号并忽略大小写，用于元数据地址比较。 */
function normalizedHostname(parsed) {
  return String(parsed.hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
}

function isMetadataHost(hostname) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) return false;
  if (METADATA_HOSTS.has(host)) return true;
  return host.endsWith('.metadata.google.internal');
}

/**
 * 家庭服务专用的 URL 校验：
 * 1. 始终只允许 http/https，且不能带账号密码；
 * 2. 始终阻断云元数据地址；
 * 3. allow_private=false 时复用现有 SSRF 校验（DNS、私网、组播等）。
 */
async function assertFamilyUrl(value, { allowPrivate = false } = {}) {
  let parsed;
  try {
    parsed = new URL(String(value));
  } catch {
    throw new HttpError(400, '服务 URL 不合法');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new HttpError(400, '服务 URL 只支持 http/https 地址');
  }
  if (parsed.username || parsed.password) {
    throw new HttpError(400, '服务 URL 不能包含账号密码');
  }
  if (isMetadataHost(normalizedHostname(parsed))) {
    throw new HttpError(400, '云元数据地址不允许探测');
  }
  if (!allowPrivate) {
    await assertSafeUrl(parsed.toString());
  }
  return parsed;
}

export function normalizeFamilyServiceInput(input, existing = null) {
  const errors = [];
  const errorDetails = [];
  const source = input && typeof input === 'object' ? input : {};

  const name = String(source.name ?? existing?.name ?? '').trim();
  if (!name) {
    errors.push('名称不能为空');
    errorDetails.push({ field: 'name', message: '名称不能为空' });
  } else if (name.length > FAMILY_NAME_MAX) {
    errors.push(`名称不能超过 ${FAMILY_NAME_MAX} 个字符`);
    errorDetails.push({ field: 'name', message: `名称不能超过 ${FAMILY_NAME_MAX} 个字符` });
  }

  const group = String(source.group ?? existing?.group ?? '').trim();
  if (group.length > FAMILY_GROUP_MAX) {
    errors.push(`分组不能超过 ${FAMILY_GROUP_MAX} 个字符`);
    errorDetails.push({ field: 'group', message: `分组不能超过 ${FAMILY_GROUP_MAX} 个字符` });
  }

  let url = existing?.url || '';
  if (source.url !== undefined) {
    url = typeof source.url === 'string' ? source.url.trim() : '';
  }
  if (!url && !existing) {
    errors.push('服务 URL 不能为空');
    errorDetails.push({ field: 'url', message: '服务 URL 不能为空' });
  } else if (url.length > FAMILY_URL_MAX) {
    errors.push(`服务 URL 不能超过 ${FAMILY_URL_MAX} 个字符`);
    errorDetails.push({ field: 'url', message: `服务 URL 不能超过 ${FAMILY_URL_MAX} 个字符` });
  } else if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        errors.push('服务 URL 只支持 http/https 地址');
        errorDetails.push({ field: 'url', message: '只支持 http/https 地址' });
      }
      if (parsed.username || parsed.password) {
        errors.push('服务 URL 不能包含账号密码');
        errorDetails.push({ field: 'url', message: '不能包含账号密码' });
      }
      if (isMetadataHost(normalizedHostname(parsed))) {
        errors.push('云元数据地址不允许探测');
        errorDetails.push({ field: 'url', message: '云元数据地址不允许探测' });
      }
    } catch {
      errors.push('服务 URL 不合法');
      errorDetails.push({ field: 'url', message: '服务 URL 不合法' });
    }
  }

  let intervalSeconds;
  if (source.intervalSeconds === undefined) {
    intervalSeconds = existing?.intervalSeconds ?? FAMILY_INTERVAL_DEFAULT;
  } else {
    const num = Number(source.intervalSeconds);
    if (!Number.isInteger(num) || num < FAMILY_INTERVAL_MIN || num > FAMILY_INTERVAL_MAX) {
      errors.push(`检查间隔需在 ${FAMILY_INTERVAL_MIN}–${FAMILY_INTERVAL_MAX} 秒之间`);
      errorDetails.push({
        field: 'intervalSeconds',
        message: `检查间隔需在 ${FAMILY_INTERVAL_MIN}–${FAMILY_INTERVAL_MAX} 秒之间`,
      });
      intervalSeconds = FAMILY_INTERVAL_DEFAULT;
    } else {
      intervalSeconds = num;
    }
  }

  const enabled =
    source.enabled === undefined
      ? (existing ? Boolean(existing.enabled) : true)
      : Boolean(source.enabled);
  const allowPrivate =
    source.allowPrivate === undefined
      ? (existing ? Boolean(existing.allowPrivate) : false)
      : Boolean(source.allowPrivate);

  return {
    errors,
    errorDetails,
    value: {
      name,
      group,
      url,
      intervalSeconds,
      enabled,
      allowPrivate,
      host: url ? hostOf(url) : existing?.host || '',
    },
  };
}

function latestCheckSubquery() {
  return `(
    SELECT id FROM family_service_checks
     WHERE service_id = family_services.id
     ORDER BY checked_at DESC, id DESC LIMIT 1
  )`;
}

function listServiceRows() {
  return db
    .prepare(
      `SELECT family_services.*,
              c.status AS last_status,
              c.elapsed_ms AS last_elapsed_ms,
              c.error_code AS last_error_code,
              c.checked_at AS last_checked_at
         FROM family_services
         LEFT JOIN family_service_checks c
           ON c.id = ${latestCheckSubquery()}
        ORDER BY family_services.group_name COLLATE NOCASE,
                 family_services.name COLLATE NOCASE,
                 family_services.id ASC`
    )
    .all();
}

export function serializeFamilyService(row) {
  const status = FAMILY_STATUSES.includes(row.last_status) ? row.last_status : 'unknown';
  return {
    id: Number(row.id),
    name: row.name,
    group: row.group_name || '',
    host: row.url_host || '',
    enabled: Boolean(row.enabled),
    allowPrivate: Boolean(row.allow_private),
    intervalSeconds: Number(row.interval_seconds) || FAMILY_INTERVAL_DEFAULT,
    lastStatus: status,
    lastElapsedMs: Number(row.last_elapsed_ms) || 0,
    lastErrorCode: row.last_error_code || '',
    lastCheckedAt: row.last_checked_at || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listFamilyServices() {
  return listServiceRows().map(serializeFamilyService);
}

export function getFamilyServiceRow(id) {
  return db.prepare('SELECT * FROM family_services WHERE id = ?').get(Number(id)) || null;
}

export function getFamilyService(id) {
  const row = getFamilyServiceRow(id);
  return row ? serializeFamilyService(row) : null;
}

function decodedUrl(row) {
  try {
    return row?.url_cipher ? decryptSecret(row.url_cipher) : '';
  } catch {
    return '';
  }
}

export function getFamilyServiceWithUrl(id) {
  const row = getFamilyServiceRow(id);
  if (!row) return null;
  return { ...serializeFamilyService(row), url: decodedUrl(row) };
}

export async function createFamilyService(input) {
  const { errors, errorDetails, value } = normalizeFamilyServiceInput(input);
  if (errors.length) {
    throw new HttpError(400, errors[0], { errors, errorDetails, field: errorDetails[0]?.field });
  }
  await assertFamilyUrl(value.url, { allowPrivate: value.allowPrivate });
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO family_services
        (name, group_name, url_cipher, url_host, allow_private, enabled,
         interval_seconds, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      value.name,
      value.group,
      encryptSecret(value.url),
      value.host,
      value.allowPrivate ? 1 : 0,
      value.enabled ? 1 : 0,
      value.intervalSeconds,
      now,
      now
    );
  return getFamilyService(Number(info.lastInsertRowid));
}

export async function updateFamilyService(id, input) {
  const row = getFamilyServiceRow(id);
  if (!row) throw new HttpError(404, '家庭服务不存在');
  const existing = {
    ...serializeFamilyService(row),
    url: decodedUrl(row),
  };
  const { errors, errorDetails, value } = normalizeFamilyServiceInput(input, existing);
  if (errors.length) {
    throw new HttpError(400, errors[0], { errors, errorDetails, field: errorDetails[0]?.field });
  }
  await assertFamilyUrl(value.url, { allowPrivate: value.allowPrivate });
  db.prepare(
    `UPDATE family_services
        SET name = ?, group_name = ?, url_cipher = ?, url_host = ?,
            allow_private = ?, enabled = ?, interval_seconds = ?, updated_at = ?
      WHERE id = ?`
  ).run(
    value.name,
    value.group,
    encryptSecret(value.url),
    value.host,
    value.allowPrivate ? 1 : 0,
    value.enabled ? 1 : 0,
    value.intervalSeconds,
    nowIso(),
    Number(id)
  );
  return getFamilyService(id);
}

export function deleteFamilyService(id) {
  const info = db.prepare('DELETE FROM family_services WHERE id = ?').run(Number(id));
  return Number(info.changes) > 0;
}

function classifyStatusCode(statusCode) {
  if (statusCode >= 200 && statusCode < 400) return 'online';
  if (statusCode === 401 || statusCode === 403) return 'auth';
  return 'error';
}

function classifyFetchError(err, aborted) {
  if (aborted) return 'timeout';
  const code = String(err?.cause?.code || err?.code || '');
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'dns';
  if (
    code.startsWith('ERR_TLS') ||
    code.includes('CERT_') ||
    code.includes('UNABLE_TO_VERIFY') ||
    code.includes('SELF_SIGNED')
  ) {
    return 'tls';
  }
  return 'network';
}

async function readCappedBody(response) {
  let bytes = 0;
  try {
    if (!response.body) return 0;
    const reader = response.body.getReader();
    while (bytes < FAMILY_CHECK_MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes = Math.min(bytes + (value?.byteLength || 0), FAMILY_CHECK_MAX_BYTES);
    }
    if (bytes >= FAMILY_CHECK_MAX_BYTES) {
      try {
        await reader.cancel();
      } catch {
        /* 忽略取消失败 */
      }
    }
  } catch {
    /* 响应体读取失败不影响状态判断 */
  }
  return bytes;
}

/**
 * 只读探测单个 URL。返回 status / httpStatus / elapsedMs / errorCode，
 * 不保存任何响应体、地址或请求头。
 */
export async function probeFamilyUrl(url, { allowPrivate = false } = {}) {
  const startedAt = Date.now();
  const deadline = startedAt + FAMILY_CHECK_TIMEOUT_MS;
  let current = String(url);

  try {
    await assertFamilyUrl(current, { allowPrivate });
  } catch {
    return {
      status: 'offline',
      httpStatus: 0,
      elapsedMs: 0,
      errorCode: 'target_blocked',
    };
  }

  for (let redirects = 0; ; redirects += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return {
        status: 'offline',
        httpStatus: 0,
        elapsedMs: Date.now() - startedAt,
        errorCode: 'timeout',
      };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    let response;
    try {
      response = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'user-agent': 'Sub-Deck-StatusProbe/1.0' },
      });
    } catch (err) {
      clearTimeout(timer);
      return {
        status: 'offline',
        httpStatus: 0,
        elapsedMs: Date.now() - startedAt,
        errorCode: classifyFetchError(err, controller.signal.aborted),
      };
    }

    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      clearTimeout(timer);
      // 未消费的响应体需要主动取消，避免连接挂起。
      try {
        await response.body?.cancel();
      } catch {
        /* 忽略取消失败 */
      }
      if (redirects >= FAMILY_CHECK_MAX_REDIRECTS) {
        return {
          status: 'offline',
          httpStatus: 0,
          elapsedMs: Date.now() - startedAt,
          errorCode: 'redirect_limit',
        };
      }
      let next;
      try {
        next = new URL(location, current).toString();
      } catch {
        return {
          status: 'offline',
          httpStatus: 0,
          elapsedMs: Date.now() - startedAt,
          errorCode: 'redirect_blocked',
        };
      }
      try {
        await assertFamilyUrl(next, { allowPrivate });
      } catch {
        return {
          status: 'offline',
          httpStatus: 0,
          elapsedMs: Date.now() - startedAt,
          errorCode: 'redirect_blocked',
        };
      }
      current = next;
      continue;
    }

    await readCappedBody(response);
    clearTimeout(timer);
    return {
      status: classifyStatusCode(response.status),
      httpStatus: response.status,
      elapsedMs: Date.now() - startedAt,
      errorCode: '',
    };
  }
}

function pruneFamilyChecks(serviceId, now = nowIso()) {
  const cutoff = startOfDaysAgo(FAMILY_HISTORY_DAYS);
  db.prepare(
    `DELETE FROM family_service_checks
      WHERE service_id = ?
        AND id NOT IN (
          SELECT id FROM family_service_checks
           WHERE service_id = ?
           ORDER BY checked_at DESC, id DESC
           LIMIT ${FAMILY_HISTORY_LIMIT}
        )`
  ).run(Number(serviceId), Number(serviceId));
  db.prepare(
    'DELETE FROM family_service_checks WHERE service_id = ? AND checked_at < ?'
  ).run(Number(serviceId), cutoff);
  void now;
}

export function recordFamilyCheck(serviceId, result) {
  const checkedAt = nowIso();
  db.prepare(
    `INSERT INTO family_service_checks
      (service_id, status, http_status, elapsed_ms, error_code, checked_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    Number(serviceId),
    FAMILY_STATUSES.includes(result.status) ? result.status : 'offline',
    Number(result.httpStatus) || 0,
    Math.max(0, Math.round(Number(result.elapsedMs) || 0)),
    String(result.errorCode || ''),
    checkedAt
  );
  pruneFamilyChecks(serviceId, checkedAt);
  return checkedAt;
}

async function checkServiceRow(row) {
  const url = decodedUrl(row);
  const result = url
    ? await probeFamilyUrl(url, { allowPrivate: Boolean(row.allow_private) })
    : { status: 'offline', httpStatus: 0, elapsedMs: 0, errorCode: 'missing_url' };
  const checkedAt = recordFamilyCheck(row.id, result);
  return {
    serviceId: Number(row.id),
    name: row.name,
    status: result.status,
    httpStatus: result.httpStatus || 0,
    elapsedMs: result.elapsedMs || 0,
    errorCode: result.errorCode || '',
    checkedAt,
  };
}

export async function checkFamilyService(id) {
  const row = getFamilyServiceRow(id);
  if (!row) throw new HttpError(404, '家庭服务不存在');
  if (!row.enabled) throw new HttpError(400, '家庭服务已停用，请先启用');
  return checkServiceRow(row);
}

export function isFamilyProbeEnabled() {
  return getSetting(PROBE_ENABLED_KEY, '1') !== '0';
}

export function setFamilyProbeEnabled(enabled) {
  setSetting(PROBE_ENABLED_KEY, enabled ? '1' : '0');
  return isFamilyProbeEnabled();
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

function summarizeChecks(results) {
  const summary = { checked: results.length, online: 0, auth: 0, error: 0, offline: 0 };
  for (const result of results) {
    if (summary[result.status] !== undefined) summary[result.status] += 1;
  }
  return summary;
}

export async function checkAllFamilyServices({ manual = false } = {}) {
  if (!isFamilyProbeEnabled()) {
    throw new HttpError(400, '全局探测开关已关闭');
  }
  if (manual) {
    const elapsed = Date.now() - lastManualCheckAllAt;
    if (lastManualCheckAllAt && elapsed < FAMILY_CHECK_ALL_COOLDOWN_MS) {
      const retryAfterSeconds = Math.ceil((FAMILY_CHECK_ALL_COOLDOWN_MS - elapsed) / 1000);
      throw new HttpError(429, '全部检查过于频繁，请稍后再试', {
        retryAfterSeconds,
      });
    }
    lastManualCheckAllAt = Date.now();
  }

  const rows = db
    .prepare('SELECT * FROM family_services WHERE enabled = 1 ORDER BY id ASC')
    .all();
  if (!rows.length) return { ...summarizeChecks([]), at: nowIso() };

  const results = await mapLimit(rows, FAMILY_CHECK_CONCURRENCY, async (row) => {
    try {
      return await checkServiceRow(row);
    } catch {
      return {
        serviceId: Number(row.id),
        name: row.name,
        status: 'offline',
        httpStatus: 0,
        elapsedMs: 0,
        errorCode: 'probe_failed',
        checkedAt: nowIso(),
      };
    }
  });

  return { ...summarizeChecks(results), at: nowIso() };
}

/** 调度器只挑启用且到达各自检查间隔的服务，避免每次全量探测。 */
export async function runDueFamilyChecks(now = Date.now()) {
  if (!isFamilyProbeEnabled()) return { checked: 0, skipped: 0 };
  if (dueRunInFlight) return { checked: 0, skipped: 0, busy: true };
  dueRunInFlight = true;
  try {
    const due = db
      .prepare('SELECT * FROM family_services WHERE enabled = 1 ORDER BY id ASC')
      .all()
      .filter((row) => {
        const latest = db
          .prepare(
            'SELECT checked_at FROM family_service_checks WHERE service_id = ? ORDER BY checked_at DESC, id DESC LIMIT 1'
          )
          .get(row.id);
        const lastAt = latest?.checked_at ? Date.parse(latest.checked_at) : 0;
        const interval = (Number(row.interval_seconds) || FAMILY_INTERVAL_DEFAULT) * 1000;
        return !lastAt || now - lastAt >= interval;
      });
    if (!due.length) return { checked: 0, skipped: 0 };
    const results = await mapLimit(due, FAMILY_CHECK_CONCURRENCY, async (row) => {
      try {
        return await checkServiceRow(row);
      } catch {
        return { status: 'offline' };
      }
    });
    return { ...summarizeChecks(results), at: nowIso() };
  } finally {
    dueRunInFlight = false;
  }
}

export function startFamilyChecks({ tickMs = 30_000 } = {}) {
  if (schedulerTimer) return schedulerTimer;
  const tick = () => {
    runDueFamilyChecks().catch((err) => {
      console.error('[family] 定时探测失败:', err.message);
    });
  };
  schedulerTimer = setInterval(tick, tickMs);
  if (typeof schedulerTimer.unref === 'function') schedulerTimer.unref();
  return schedulerTimer;
}

export function stopFamilyChecks() {
  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = null;
}

export function listFamilyChecks(serviceId, { limit = FAMILY_HISTORY_LIMIT } = {}) {
  const row = getFamilyServiceRow(serviceId);
  if (!row) throw new HttpError(404, '家庭服务不存在');
  const safeLimit = Math.max(1, Math.min(FAMILY_HISTORY_LIMIT, Number(limit) || FAMILY_HISTORY_LIMIT));
  const rows = db
    .prepare(
      `SELECT status, http_status, elapsed_ms, error_code, checked_at
         FROM family_service_checks
        WHERE service_id = ? AND checked_at >= ?
        ORDER BY checked_at DESC, id DESC
        LIMIT ?`
    )
    .all(Number(serviceId), startOfDaysAgo(FAMILY_HISTORY_DAYS), safeLimit);
  return rows.map((item) => ({
    status: FAMILY_STATUSES.includes(item.status) ? item.status : 'unknown',
    httpStatus: Number(item.http_status) || 0,
    elapsedMs: Number(item.elapsed_ms) || 0,
    errorCode: item.error_code || '',
    checkedAt: item.checked_at,
  }));
}

/* ------------------------------------------------------------------ */
/* 公开状态页                                                          */
/* ------------------------------------------------------------------ */

function statusPageSlug(value, fallback = '') {
  const slug = String(value ?? fallback ?? '').trim();
  if (!slug) return '';
  if (!SLUG_RE.test(slug)) {
    throw new HttpError(400, '状态页路径只能包含字母、数字、点、下划线和短横线');
  }
  return slug;
}

export function getFamilyStatusPageConfig() {
  const enabled = getSetting(STATUS_PAGE_ENABLED_KEY, '0') === '1';
  const slug = getSetting(STATUS_PAGE_SLUG_KEY, '') || '';
  const cipher = getSetting(STATUS_PAGE_TOKEN_KEY, '') || '';
  let maskedToken = '';
  if (cipher) {
    try {
      maskedToken = maskSecret(decryptSecret(cipher));
    } catch {
      maskedToken = '';
    }
  }
  return {
    enabled,
    slug,
    hasToken: Boolean(cipher),
    maskedToken,
    publicPath: slug ? `/status/${slug}` : '',
  };
}

/**
 * 更新公开状态页配置。token 只在首次启用/轮换时返回一次，之后只返回掩码。
 */
export function updateFamilyStatusPage(input = {}) {
  const current = getFamilyStatusPageConfig();
  const source = input && typeof input === 'object' ? input : {};
  const enabled = source.enabled === undefined ? current.enabled : Boolean(source.enabled);
  let slug = current.slug;
  if (source.slug !== undefined) slug = statusPageSlug(source.slug);
  if (!slug && (enabled || source.slug !== undefined)) slug = STATUS_PAGE_DEFAULT_SLUG;

  const rotate = source.rotateToken === true;
  let token = '';
  let cipher = getSetting(STATUS_PAGE_TOKEN_KEY, '') || '';
  if (rotate || (enabled && !cipher)) {
    token = randomToken(24);
    cipher = encryptSecret(token);
  }

  setSetting(STATUS_PAGE_ENABLED_KEY, enabled ? '1' : '0');
  setSetting(STATUS_PAGE_SLUG_KEY, slug);
  if (cipher) setSetting(STATUS_PAGE_TOKEN_KEY, cipher);
  return { config: getFamilyStatusPageConfig(), token };
}

/**
 * 清除公开状态页访问密钥（不可逆）。
 *
 * 原子完成：停用状态页并删除 token 密文设置项；slug、家庭服务、检查历史和其他
 * 设置全部保持不变。不清除密文行、也不依赖解密结果，因此密文损坏时仍可删除。
 * 返回值只包含状态摘要，绝不包含 token 明文/密文/掩码。
 */
export function clearFamilyStatusPageToken() {
  db.exec('BEGIN IMMEDIATE');
  try {
    const previousEnabled = getSetting(STATUS_PAGE_ENABLED_KEY, '0') === '1';
    const previousSlug = getSetting(STATUS_PAGE_SLUG_KEY, '') || '';
    // 以设置行是否存在判断，而不是以解密结果/非空值判断：空值或损坏密文
    // 同样属于需要清除的残留行。
    const tokenRow = db
      .prepare('SELECT 1 AS present FROM settings WHERE key = ?')
      .get(STATUS_PAGE_TOKEN_KEY);
    const hadToken = Boolean(tokenRow);
    if (hadToken) deleteSetting(STATUS_PAGE_TOKEN_KEY);
    setSetting(STATUS_PAGE_ENABLED_KEY, '0');
    db.exec('COMMIT');
    return {
      cleared: hadToken,
      previousEnabled,
      previousSlug,
      config: getFamilyStatusPageConfig(),
    };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务已结束 */
    }
    throw err;
  }
}

export function validateFamilyStatusPageToken(slug, providedToken) {
  const config = getFamilyStatusPageConfig();
  if (!config.enabled || !config.slug || !config.hasToken) return false;
  if (!safeEqual(config.slug, String(slug || ''))) return false;
  let expected = '';
  try {
    expected = decryptSecret(getSetting(STATUS_PAGE_TOKEN_KEY, '') || '');
  } catch {
    return false;
  }
  return Boolean(expected) && safeEqual(expected, String(providedToken || ''));
}

/** 管理端一次性复制公开状态页链接；token 只出现在这次响应里。 */
export function getFamilyStatusPageLink() {
  const config = getFamilyStatusPageConfig();
  if (!config.enabled) throw new HttpError(400, '公开状态页未启用');
  if (!config.slug) throw new HttpError(400, '公开状态页缺少路径');
  let token = '';
  try {
    token = decryptSecret(getSetting(STATUS_PAGE_TOKEN_KEY, '') || '');
  } catch {
    token = '';
  }
  if (!token) throw new HttpError(400, '公开状态页缺少访问密钥，请先轮换 token');
  return {
    path: config.publicPath,
    queryPath: `${config.publicPath}?token=${encodeURIComponent(token)}`,
  };
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatPublicTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}

function overallStatus(services) {
  if (!services.length) return 'unknown';
  const statuses = services.map((item) => item.lastStatus);
  if (statuses.some((status) => status === 'offline')) return 'offline';
  if (statuses.some((status) => status === 'error')) return 'error';
  if (statuses.some((status) => status === 'unknown')) return 'unknown';
  if (statuses.some((status) => status === 'auth')) return 'auth';
  return 'online';
}

export function familyStatusPageData() {
  const services = listFamilyServices().filter((item) => item.enabled);
  const groups = new Map();
  for (const service of services) {
    const key = service.group || '未分组';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(service);
  }
  return {
    services,
    groups: [...groups.entries()].map(([name, items]) => ({ name, items })),
    overall: overallStatus(services),
    updatedAt: services.reduce(
      (latest, item) => (item.lastCheckedAt > latest ? item.lastCheckedAt : latest),
      ''
    ),
  };
}

export function renderFamilyStatusPageHtml() {
  const data = familyStatusPageData();
  const updated = data.updatedAt ? formatPublicTime(data.updatedAt) : '尚未检查';
  const groupsHtml = data.groups.length
    ? data.groups
        .map(
          (group) => `
        <section class="group">
          <h2>${escapeHtml(group.name)}</h2>
          <div class="cards">
            ${group.items
              .map((service) => {
                const status = FAMILY_STATUSES.includes(service.lastStatus)
                  ? service.lastStatus
                  : 'unknown';
                const label = FAMILY_STATUS_LABELS[status];
                const checked = service.lastCheckedAt
                  ? formatPublicTime(service.lastCheckedAt)
                  : '尚未检查';
                const elapsed =
                  status !== 'unknown' && service.lastElapsedMs
                    ? `<span class="meta">耗时 ${service.lastElapsedMs} ms</span>`
                    : '';
                return `
              <article class="card">
                <div class="card-head">
                  <span class="name">${escapeHtml(service.name)}</span>
                  <span class="pill pill-${status}">${label}</span>
                </div>
                <div class="meta">${escapeHtml(checked)}</div>
                ${elapsed}
              </article>`;
              })
              .join('')}
          </div>
        </section>`
        )
        .join('')
    : '<p class="empty">暂无已启用的家庭服务</p>';

  const overallLabel = FAMILY_STATUS_LABELS[data.overall] || '未检查';
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>家庭服务状态</title>
<style>
  :root { color-scheme: light dark; --bg:#f5f6f8; --card:#fff; --text:#1d2129; --muted:#64708a; --line:#e3e7ee;
          --online:#178a4c; --auth:#9a6200; --error:#c43131; --offline:#6b7280; --unknown:#64708a; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#14171c; --card:#1d222a; --text:#e8ecf2; --muted:#98a3b5; --line:#2d3440;
            --online:#3ddc84; --auth:#f2b544; --error:#ff6b6b; --offline:#9aa4b2; --unknown:#98a3b5; }
  }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text);
         font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
         line-height:1.5; }
  main { max-width:960px; margin:0 auto; padding:32px 20px 48px; }
  header { margin-bottom:24px; }
  h1 { font-size:22px; margin:0 0 6px; }
  .brand { font-size:12px; letter-spacing:.08em; text-transform:uppercase; color:var(--muted); margin-bottom:8px; }
  .summary { display:flex; flex-wrap:wrap; gap:12px 20px; align-items:center; color:var(--muted); font-size:14px; }
  .overall { font-weight:600; color:var(--text); }
  section.group { margin-top:24px; }
  h2 { font-size:15px; margin:0 0 10px; color:var(--muted); font-weight:600; }
  .cards { display:grid; gap:10px; grid-template-columns:1fr; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:14px 16px; }
  .card-head { display:flex; align-items:center; justify-content:space-between; gap:12px; }
  .name { font-weight:600; word-break:break-word; }
  .meta { color:var(--muted); font-size:13px; margin-top:4px; }
  .pill { border-radius:999px; padding:2px 10px; font-size:12px; white-space:nowrap; border:1px solid currentColor; }
  .pill-online { color:var(--online); }
  .pill-auth { color:var(--auth); }
  .pill-error { color:var(--error); }
  .pill-offline { color:var(--offline); }
  .pill-unknown { color:var(--unknown); }
  .empty { color:var(--muted); }
  footer { margin-top:32px; color:var(--muted); font-size:12px; }
  @media (min-width:720px) { .cards { grid-template-columns:repeat(2, minmax(0,1fr)); } }
  @media (max-width:390px) { main { padding:20px 14px 36px; } h1 { font-size:19px; } }
</style>
</head>
<body>
<main>
  <header>
    <div class="brand">Sub-Deck</div>
    <h1>家庭服务状态</h1>
    <div class="summary">
      <span class="overall">整体：${overallLabel}</span>
      <span>更新于 ${escapeHtml(updated)}</span>
    </div>
  </header>
  ${groupsHtml}
  <footer>只读状态页 · 不包含服务地址、密钥或错误详情</footer>
</main>
</body>
</html>`;
}

/** 公开入口：禁用、路径不匹配或 token 错误一律返回 null（调用方回 404）。 */
export function getPublicFamilyStatusPage(slug, token) {
  if (!validateFamilyStatusPageToken(slug, token)) return null;
  return renderFamilyStatusPageHtml();
}

/* 仅测试使用：重置“全部检查”进程内限频。 */
export function resetFamilyCheckAllLimitForTest() {
  lastManualCheckAllAt = 0;
}

export function familyMetadataHostname(hostname) {
  return isMetadataHost(hostname);
}
