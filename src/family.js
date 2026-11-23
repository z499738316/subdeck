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
} from './infra/crypto.js';
import { HttpError } from './errors.js';
import { statusPageSlug, STATUS_PAGE_DEFAULT_SLUG } from './modules/family/family-status-slug.js';
export { STATUS_PAGE_DEFAULT_SLUG } from './modules/family/family-status-slug.js';
import { assertSafeUrl } from './tvbox.js';
import { errText, moduleLogger } from './infra/logger.js';
import { createFamilyNormalize } from './modules/family/normalize/index.js';
import { createFamilyProbe } from './modules/family/probe/index.js';
import { createFamilyRender } from './modules/family/render/index.js';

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

/*
 * 输入归一化域（S4-19 移至 src/modules/family/normalize/）：
 * normalizeFamilyServiceInput 与私有 hostOf 按原顺序分段归位；FAMILY_* 常量
 * 与 normalizedHostname/isMetadataHost 留根单主，经冻结 deps 注入，目录不
 * 反向 import 本门面。公共签名保持 (input, existing = null)。
 */
const FAMILY_NORMALIZE_DEPS = Object.freeze({
  FAMILY_NAME_MAX,
  FAMILY_GROUP_MAX,
  FAMILY_URL_MAX,
  FAMILY_INTERVAL_MIN,
  FAMILY_INTERVAL_MAX,
  FAMILY_INTERVAL_DEFAULT,
  normalizedHostname,
  isMetadataHost,
});
const { normalizeFamilyServiceInput: normalizeFamilyServiceInputImpl } =
  createFamilyNormalize(FAMILY_NORMALIZE_DEPS);

export function normalizeFamilyServiceInput(input, existing = null) {
  return normalizeFamilyServiceInputImpl(input, existing);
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

/*
 * 探测域（S4-19 移至 src/modules/family/probe/）：probeFamilyUrl 与私有
 * classifyStatusCode/classifyFetchError/readCappedBody 按原顺序分段归位；
 * FAMILY_CHECK_* 常量与 assertFamilyUrl 留根单主，经冻结 deps 注入。
 * 只读 GET、manual 重定向、每跳重验、3 跳/5s/64KB 上限与仅 UA 头零改动。
 */
const FAMILY_PROBE_DEPS = Object.freeze({
  FAMILY_CHECK_TIMEOUT_MS,
  FAMILY_CHECK_MAX_BYTES,
  FAMILY_CHECK_MAX_REDIRECTS,
  assertFamilyUrl,
});
const { probeFamilyUrl: probeFamilyUrlImpl } = createFamilyProbe(FAMILY_PROBE_DEPS);

export async function probeFamilyUrl(url, { allowPrivate = false } = {}) {
  return probeFamilyUrlImpl(url, { allowPrivate });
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

// 定时探测失败只记去 URL 的错误摘要；logger/run 仅测试注入，生产走默认值。
const LOG_MODULE = 'family';
const familyLogger = moduleLogger(LOG_MODULE);
export function startFamilyChecks({ tickMs = 30_000, logger = familyLogger, run = runDueFamilyChecks } = {}) {
  if (schedulerTimer) return schedulerTimer;
  const tick = () =>
    run().catch((err) =>
      moduleLogger(LOG_MODULE, logger).error('定时探测失败', { error: errText(err) }),
    );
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
  // 空且启用时回退默认值；空且停用保持空，避免停用页面继续暴露旧地址。
  if (!slug && enabled) slug = STATUS_PAGE_DEFAULT_SLUG;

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
  let expected;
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
  let token;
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

/*
 * 渲染域（S4-19 移至 src/modules/family/render/）：renderFamilyStatusPageHtml
 * 拆 renderGroupSection/renderServiceCard/renderDocument 分段，模板逐字节
 * 等价；escapeHtml/formatPublicTime 随域私有。familyStatusPageData 与
 * FAMILY_STATUSES/FAMILY_STATUS_LABELS 留根单主，经冻结 deps 注入。
 */
const FAMILY_RENDER_DEPS = Object.freeze({
  familyStatusPageData,
  FAMILY_STATUSES,
  FAMILY_STATUS_LABELS,
});
const { renderFamilyStatusPageHtml: renderFamilyStatusPageHtmlImpl } =
  createFamilyRender(FAMILY_RENDER_DEPS);

export function renderFamilyStatusPageHtml() {
  return renderFamilyStatusPageHtmlImpl();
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
