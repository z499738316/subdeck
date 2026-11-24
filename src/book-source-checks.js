import { db, listResourcesByKind } from './db.js';
import { sha1 } from './infra/crypto.js';
import { LEGADO_BOOK_SOURCE_KIND, parseBookSourceDocument } from './legado.js';
import { moduleLogger } from './infra/logger.js';
import { sleep } from './modules/book-source-checks/fetch/outcome.js';
import { createBookSourceFetch } from './modules/book-source-checks/fetch/redirects.js';
import { createBookSourceMaintenanceDomain } from './modules/book-source-checks/maintenance/index.js';
import { createBookSourceRunDomain } from './modules/book-source-checks/run/start.js';
import { createBookSourceOverviewDomain } from './modules/book-source-checks/overview/index.js';
import { createBookSourceDetailDomain } from './modules/book-source-checks/detail/index.js';
import { createBookSourceExportDomain } from './modules/book-source-checks/export/index.js';
import { createBookSourceAutoDomain } from './modules/book-source-checks/auto/index.js';

/*
 * D3 书源可达性体检（1.24.0）
 *
 * 只做网络层探测：不执行书源 JS、不解析搜索/目录/正文规则，不修改书源。
 * 结果分三态：pass / suspect / unknown。拿不准一律 unknown，宁可漏报不误报。
 *
 * 安全约束：
 * - 只允许 http/https，逐跳复用 assertSafeUrl，默认阻止内网/本机；
 * - 只发送 User-Agent，不发送 Cookie/Authorization/Referer 或其他 header；
 * - 数据库只存 source_hash、host、名称、状态与指标，不存完整 URL/header/正文；
 * - 响应正文最多读取 2 MB 用于字节计数与前 64 KB 特征嗅探，随后丢弃。
 *
 * S4-17：单地址重定向探测内核（fetchWithRedirects 及专属 helper）移至
 * src/modules/book-source-checks/fetch/，探测组合与批次执行/启动/取消/单条复检
 * （executeRun/startBookSourceCheckRun/probe 组合）移至 run/；两个私有目录只被
 * 本门面引用。本文件保留常量、timing 单例（set/reset ForTest）、L1/L2 构造、
 * 全集与 DB、看板/详情/导出、自动体检及 __test 门面；公共导出名/typeof/arity 不变。
 *
 * S6-1：看板概览、CSV 导出、详情/历史/聚合预览、保留策略、自动体检五域移至
 * src/modules/book-source-checks/{overview,export,detail,maintenance,auto}/；本文件
 * 保留常量、timing 单例、L1/L2 构造、全集与 DB、fetch/run 接线与公共门面。
 */

export const BOOK_SOURCE_CHECK_STATUSES = ['pass', 'suspect', 'unknown'];
export const BOOK_SOURCE_CHECK_MAX_SOURCES = 200;
export const BOOK_SOURCE_CHECK_MAX_REQUESTS = 800;
export const BOOK_SOURCE_CHECK_HISTORY_LIMIT = 10;
export const BOOK_SOURCE_EXPIRE_DAYS = 30;

export const DEFAULT_BOOK_SOURCE_UA = 'Sub-Deck-HealthCheck/1.0';
export const BOOK_SOURCE_KEY_PLACEHOLDER = '%E6%B5%8B%E8%AF%95';
const MAX_URL_LENGTH = 2048;
const MAX_UA_LENGTH = 512;
const STATUS_LABELS = {
  pass: '通过',
  suspect: '疑似失效',
  unknown: '未知',
  unchecked: '未体检',
  disabled: '不参与',
};

export const REASON_META = {
  dns_error: { label: 'DNS 解析失败', status: 'suspect' },
  tls_error: { label: 'TLS 握手失败', status: 'suspect' },
  connect_error: { label: '连接失败', status: 'suspect' },
  connect_timeout: { label: '连接超时', status: 'suspect' },
  redirects: { label: '重定向次数过多', status: 'suspect' },
  http_404: { label: '页面不存在（404）', status: 'suspect' },
  http_410: { label: '页面已删除（410）', status: 'suspect' },
  http_5xx: { label: '服务器错误（5xx）', status: 'suspect' },
  http_401: { label: '需要登录（401）', status: 'unknown' },
  http_403: { label: '拒绝访问（403）', status: 'unknown' },
  rate_limited: { label: '请求过于频繁（429）', status: 'unknown' },
  http_4xx: { label: '其他客户端错误（4xx）', status: 'unknown' },
  http_3xx: { label: '其他重定向（3xx）', status: 'unknown' },
  redirect_error: { label: '重定向地址缺失或无效', status: 'unknown' },
  empty_body: { label: '响应为空', status: 'unknown' },
  login_or_captcha: { label: '登录页 / 验证码', status: 'unknown' },
  js_challenge: { label: 'JS / WAF 挑战', status: 'unknown' },
  blocked_private: { label: '内网 / 本机地址已阻止', status: 'unknown' },
  invalid_url: { label: '地址无效', status: 'unknown' },
  no_probe_target: { label: '没有可探测的 http(s) 地址', status: 'unknown' },
  l2_unbuildable: { label: '搜索地址无法构造', status: 'unknown' },
  l1_failed_l2_ok: { label: '首页失败但搜索可达', status: 'unknown' },
  cancelled: { label: '已取消', status: 'unknown' },
  incomplete: { label: '未完成（总超时/中断）', status: 'unknown' },
  resource_parse_error: { label: '合集内容无法解析', status: 'unknown' },
};

export function reasonLabel(code) {
  return REASON_META[code]?.label || '';
}

export function statusLabel(value) {
  return STATUS_LABELS[value] || '未知';
}

const DEFAULT_TIMING = {
  requestTimeoutMs: 10 * 1000,
  sourceBudgetMs: 30 * 1000,
  runBudgetMs: 5 * 60 * 1000,
  retryDelayMs: 2000,
  hostIntervalMs: 1000,
  manualCooldownMs: 5 * 60 * 1000,
  singleCooldownMs: 5 * 60 * 1000,
  autoInitialDelayMs: 60 * 1000,
  autoTickMs: 60 * 1000,
};
let timing = { ...DEFAULT_TIMING };

export function setBookSourceCheckTimingForTest(next = {}) {
  const merged = { ...timing };
  for (const key of Object.keys(DEFAULT_TIMING)) {
    if (Number.isFinite(next[key]) && next[key] >= 0) merged[key] = next[key];
  }
  timing = merged;
}

export function resetBookSourceCheckTimingForTest() {
  timing = { ...DEFAULT_TIMING };
}

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

function nowIso() {
  return new Date().toISOString();
}

function isoFrom(ms) {
  return new Date(ms).toISOString();
}

function clampText(value, max) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max); // eslint-disable-line no-control-regex -- 有意匹配 C0 控制字符与 DEL
}

function isHtmlType(value) {
  const type = String(value || '').toLowerCase();
  return !type || type.startsWith('text/html') || type.startsWith('application/xhtml+xml');
}

function safeHost(value) {
  try {
    return new URL(String(value)).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isRetryable(result) {
  if (!result) return false;
  if (result.incomplete || result.cancelled) return false;
  if (['dns_error', 'tls_error', 'connect_error', 'connect_timeout', 'http_5xx'].includes(result.reasonCode)) {
    return true;
  }
  return false;
}

function hashOf(url) {
  return sha1(String(url ?? '').trim());
}

/* ------------------------------------------------------------------ */
/* 探测构造：UA、L1、L2                                                 */
/* ------------------------------------------------------------------ */

export function parseBookSourceUserAgent(item) {
  let header = item?.header;
  if (typeof header === 'string') {
    const text = header.trim();
    if (!text || text.startsWith('@js') || text.startsWith('<js')) return DEFAULT_BOOK_SOURCE_UA;
    try {
      header = JSON.parse(text);
    } catch {
      return DEFAULT_BOOK_SOURCE_UA;
    }
  }
  if (!header || typeof header !== 'object' || Array.isArray(header)) {
    return DEFAULT_BOOK_SOURCE_UA;
  }
  let ua = '';
  for (const [key, value] of Object.entries(header)) {
    if (key.toLowerCase() !== 'user-agent') continue;
    if (typeof value === 'string') ua = value;
    break;
  }
  ua = ua.replace(/[\r\n]/g, '').trim();
  return ua ? ua.slice(0, MAX_UA_LENGTH) : DEFAULT_BOOK_SOURCE_UA;
}

function analyzeL1(urlValue) {
  const url = String(urlValue ?? '').trim();
  const base = {
    ok: false,
    reasonCode: 'no_probe_target',
    url: '',
    host: '',
  };
  if (!url) return base;
  if (url.length > MAX_URL_LENGTH) return base;
  if (/[\u0000-\u001f\u007f]/.test(url)) return base; // eslint-disable-line no-control-regex -- 有意匹配 C0 控制字符与 DEL，拒绝含控制字符的 URL
  if (url.includes('{{') || /@js|<js/i.test(url)) return base;

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { ...base, reasonCode: 'invalid_url' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return base;
  if (parsed.username || parsed.password) {
    return { ...base, reasonCode: 'invalid_url', host: parsed.hostname.toLowerCase() };
  }
  return { ok: true, reasonCode: '', url, host: parsed.hostname.toLowerCase() };
}

function analyzeL2(searchValue) {
  const search = String(searchValue ?? '').trim();
  if (!search || /@js|<js/i.test(search)) {
    return { applicable: false, unbuildable: false, url: '', host: '' };
  }
  const placeholders = [...search.matchAll(/\{\{([^{}]*)\}\}/g)];
  if (!placeholders.length) return { applicable: false, unbuildable: false, url: '', host: '' };
  if (placeholders.some((match) => match[1] !== 'key' && match[1] !== 'page')) {
    return { applicable: false, unbuildable: false, url: '', host: '' };
  }
  if (!/^https?:\/\//i.test(search)) {
    // 相对地址或非 http(s) 的 searchUrl 不做 base 拼接，按仅站点处理。
    return { applicable: false, unbuildable: false, url: '', host: '' };
  }

  const built = search
    .replace(/\{\{key\}\}/g, BOOK_SOURCE_KEY_PLACEHOLDER)
    .replace(/\{\{page\}\}/g, '1');
  let parsed;
  try {
    parsed = new URL(built);
  } catch {
    return { applicable: true, unbuildable: true, url: '', host: '' };
  }
  if (
    built.length > MAX_URL_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(built) || // eslint-disable-line no-control-regex -- 有意匹配 C0 控制字符与 DEL，拒绝含控制字符的 URL
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username ||
    parsed.password
  ) {
    return { applicable: true, unbuildable: true, url: '', host: '' };
  }
  return {
    applicable: true,
    unbuildable: false,
    url: built,
    host: parsed.hostname.toLowerCase(),
  };
}

/** 分析一条书源可探测的 L1/L2 地址；不发起请求。 */
export function analyzeBookSourceTarget(item) {
  const l1 = analyzeL1(item?.bookSourceUrl);
  const l2 = analyzeL2(item?.searchUrl);
  const probeLevel = l2.applicable || l2.unbuildable ? 'site_search' : 'site';
  return {
    l1,
    l2,
    probeLevel,
    probeable: l1.ok,
    reasonCode: l1.ok ? '' : l1.reasonCode,
  };
}

/* ------------------------------------------------------------------ */
/* 挑战特征                                                            */
/* ------------------------------------------------------------------ */

export function detectBookSourceChallenge(sample, finalUrl, contentType) {
  if (!isHtmlType(contentType) || !sample) return '';
  const lower = sample.toLowerCase();
  const pathname = (() => {
    try {
      return new URL(finalUrl).pathname.toLowerCase();
    } catch {
      return '';
    }
  })();
  const loginPath = /\/(login|signin|sign-in|passport|sso)(\/|$)/.test(pathname) ||
    /\/(auth|account)\/login/.test(pathname);
  const loginText = ['请先登录', '请登录后', '登录后查看', 'login required', 'please sign in'];
  const captcha = ['captcha', '验证码', '人机验证', '滑动验证', '安全验证'];
  const jsChallenge = [
    '__cf_chl',
    'cf-challenge',
    'cf_chl_opt',
    'challenge-platform',
    'just a moment...',
    'attention required! | cloudflare',
    'enable javascript',
    'javascript is required',
    '请开启 javascript',
    '请启用 javascript',
  ];
  if (loginPath || loginText.some((item) => lower.includes(item)) || captcha.some((item) => lower.includes(item))) {
    return 'login_or_captcha';
  }
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(sample);
  const titleText = titleMatch ? titleMatch[1].replace(/<[^>]*>/g, '').trim() : '';
  const visible = sample
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const shell = !titleText && visible.length < 50 && /<script/i.test(sample);
  if (jsChallenge.some((item) => lower.includes(item)) || shell) return 'js_challenge';
  return '';
}

/* ------------------------------------------------------------------ */
/* 书源全集与数据库                                                    */
/* ------------------------------------------------------------------ */

function parseResourceSources(resource) {
  try {
    const parsed = parseBookSourceDocument(resource.content, `书源「${resource.name}」`);
    if (parsed.errors.length) {
      return { error: true, sources: [] };
    }
    return { error: false, sources: parsed.items };
  } catch {
    return { error: true, sources: [] };
  }
}

/**
 * 解析所有书源合集，得到跨合集去重后的书源清单。
 * URL 与原始 header 只用于本次运行内的探测，不写入数据库。
 */
export function buildBookSourceUniverse({ resourceIds = null, includeDisabledResources = false } = {}) {
  const allResources = listResourcesByKind(LEGADO_BOOK_SOURCE_KIND);
  const selected = [];
  let parseErrors = 0;
  const byHash = new Map();
  const collections = [];

  for (const resource of allResources) {
    const selectedById =
      Array.isArray(resourceIds) && resourceIds.length
        ? resourceIds.includes(resource.id)
        : !Array.isArray(resourceIds) || resourceIds === null
          ? true
          : false;
    if (Array.isArray(resourceIds) && resourceIds.length) {
      if (!selectedById) continue;
    } else if (!includeDisabledResources && !resource.enabled) {
      continue;
    }
    selected.push(resource);
  }

  for (const resource of selected) {
    const parsed = parseResourceSources(resource);
    collections.push({
      id: resource.id,
      name: resource.name,
      enabled: Boolean(resource.enabled),
      parseError: parsed.error,
      sourceCount: parsed.sources.length,
    });
    if (parsed.error) {
      parseErrors += 1;
      continue;
    }
    for (const item of parsed.sources) {
      const url = String(item.bookSourceUrl ?? '').trim();
      if (!url) continue;
      const hash = hashOf(url);
      const entry = byHash.get(hash);
      const collection = { id: resource.id, name: resource.name, enabled: Boolean(resource.enabled) };
      if (entry) {
        if (!entry.collections.some((candidate) => candidate.id === collection.id)) {
          entry.collections.push(collection);
        }
        if (item.enabled !== false && entry.disabled) {
          entry.item = item;
          entry.disabled = false;
          entry.name = clampText(item.bookSourceName, 200) || entry.name;
          entry.group = clampText(item.bookSourceGroup, 200) || entry.group;
        }
        continue;
      }
      byHash.set(hash, {
        hash,
        url,
        item,
        name: clampText(item.bookSourceName, 200) || clampText(url, 200),
        group: clampText(item.bookSourceGroup, 200),
        disabled: item.enabled === false,
        collections: [collection],
      });
    }
  }

  return {
    sources: [...byHash.values()],
    resources: selected,
    collections,
    parseErrorCount: parseErrors,
    disabledResourceCount: selected.filter((resource) => !resource.enabled).length,
  };
}

function rowToCheck(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    runId: row.run_id || '',
    hash: row.source_hash,
    name: row.source_name || '',
    group: row.source_group || '',
    host: row.host || '',
    l2Host: row.l2_host || '',
    status: row.status,
    reasonCode: row.reason_code || '',
    reasonLabel: reasonLabel(row.reason_code),
    stage: row.stage || '',
    probeLevel: row.probe_level || 'site',
    httpStatusL1: Number(row.http_status_l1) || 0,
    httpStatusL2: Number(row.http_status_l2) || 0,
    attemptsL1: Number(row.attempts_l1) || 0,
    attemptsL2: Number(row.attempts_l2) || 0,
    redirects: Number(row.redirects) || 0,
    elapsedMs: Number(row.elapsed_ms) || 0,
    bodyBytes: Number(row.body_bytes) || 0,
    truncated: Boolean(row.truncated),
    trigger: row.trigger || '',
    checkedAt: row.checked_at,
  };
}

function insertCheckRow(result) {
  const at = nowIso();
  const info = db
    .prepare(
      `INSERT INTO book_source_checks
        (run_id, source_hash, source_name, source_group, host, l2_host, status,
         reason_code, stage, probe_level, http_status_l1, http_status_l2,
         attempts_l1, attempts_l2, redirects, elapsed_ms, body_bytes, truncated,
         trigger, checked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      result.runId || '',
      result.hash,
      result.name || '',
      result.group || '',
      result.host || '',
      result.l2Host || '',
      result.status,
      result.reasonCode || '',
      result.stage || '',
      result.probeLevel || 'site',
      Number(result.httpStatusL1) || 0,
      Number(result.httpStatusL2) || 0,
      Number(result.attemptsL1) || 0,
      Number(result.attemptsL2) || 0,
      Number(result.redirects) || 0,
      Number(result.elapsedMs) || 0,
      Number(result.bodyBytes) || 0,
      result.truncated ? 1 : 0,
      result.trigger || 'batch',
      at,
      at
    );
  return Number(info.lastInsertRowid);
}

function latestRows() {
  return db
    .prepare(
      `SELECT c.* FROM book_source_checks c
       JOIN (SELECT source_hash, MAX(id) AS id FROM book_source_checks GROUP BY source_hash) m
         ON m.id = c.id`
    )
    .all();
}

function latestSingleRows() {
  return db
    .prepare(
      `SELECT c.* FROM book_source_checks c
       JOIN (
         SELECT source_hash, MAX(id) AS id FROM book_source_checks
         WHERE trigger = 'single' GROUP BY source_hash
       ) m ON m.id = c.id`
    )
    .all();
}

function rowIsExpired(row, now = Date.now()) {
  const at = Date.parse(row?.checked_at || '');
  if (!Number.isFinite(at)) return false;
  return now - at > BOOK_SOURCE_EXPIRE_DAYS * 24 * 3600 * 1000;
}

/** 最新结果中仍在 30 天内、状态为 suspect 的 source_hash 集合。 */
export function getActiveSuspectHashes(now = Date.now()) {
  const set = new Set();
  for (const row of latestRows()) {
    if (row.status === 'suspect' && !rowIsExpired(row, now)) set.add(row.source_hash);
  }
  return set;
}

/** 返回 hash -> 最新结果（内部使用）。 */
export function getBookSourceHealthMap(now = Date.now()) {
  const map = new Map();
  for (const row of latestRows()) {
    map.set(row.source_hash, {
      status: row.status,
      reasonCode: row.reason_code || '',
      checkedAt: row.checked_at,
      expired: rowIsExpired(row, now),
    });
  }
  return map;
}

/**
 * 聚合预览：按当前合并后的书源条目统计健康过滤结果。
 * 入参可以是 URL 字符串，也可以是解析后的书源条目；停用条目与公开正文一致，永不排除。
 */
export function summarizeBookSourceHealthForUrls(entries, now = Date.now()) {
  const map = getBookSourceHealthMap(now);
  let excluded = 0;
  let unknown = 0;
  let unchecked = 0;
  let expired = 0;
  const seen = new Set();
  for (const value of Array.isArray(entries) ? entries : []) {
    const isItem = value !== null && typeof value === 'object';
    const url = isItem ? value.bookSourceUrl ?? value.url : value;
    const disabled = isItem && value.enabled === false;
    const hash = hashOf(url);
    if (seen.has(hash)) continue;
    seen.add(hash);
    const health = map.get(hash);
    if (!health) {
      unchecked += 1;
      continue;
    }
    if (health.expired) expired += 1;
    if (!disabled && health.status === 'suspect' && !health.expired) excluded += 1;
    if (health.status === 'unknown' || health.expired) unknown += 1;
  }
  return { merged: seen.size, excluded, retained: seen.size - excluded, unknown, unchecked, expired };
}

/* ------------------------------------------------------------------ */
/* 域接线（S4-17 fetch/run；S6-1 五外围域）                            */
/* ------------------------------------------------------------------ */

// 批次/派发日志只记 runId/计数/去 URL 的错误信息，防路径 token 入日志；错误摘要额外把控制字符换空格
const LOG_MODULE = 'book-source-check';
const checkLogger = moduleLogger(LOG_MODULE);

// timing 是根门面唯一单主状态；各域经 getTiming 活引用读取，
// set/resetBookSourceCheckTimingForTest 替换对象后域内立即生效（禁止 import 期快照）。
const getTiming = () => timing;

// 初始化顺序冻结（S6-1）：maintenance → fetch → run → overview → detail → export → auto。
// 跨域能力只经本门面最小集合注入；五个私有目录不 import 根/兄弟目录/fetch/run。
const { purgeBookSourceCheckData, markInterruptedBookSourceRuns } =
  createBookSourceMaintenanceDomain({ isoFrom });

const FETCH_DEPS = Object.freeze({
  safeHost,
  detectBookSourceChallenge,
  getTiming,
});
const { fetchWithRedirects } = createBookSourceFetch(FETCH_DEPS);

// run 域不 import fetch/ 私有目录、不反向 import 本门面：fetchWithRedirects/sleep
// 与共享 helper、单例活引用统一经 RUN_DEPS 注入（S4-7 冻结 deps 模式）。
const RUN_DEPS = Object.freeze({
  safeHost,
  isRetryable,
  nowIso,
  isoFrom,
  clampText,
  statusLabel,
  analyzeBookSourceTarget,
  parseBookSourceUserAgent,
  DEFAULT_BOOK_SOURCE_UA,
  BOOK_SOURCE_CHECK_MAX_SOURCES,
  BOOK_SOURCE_CHECK_MAX_REQUESTS,
  buildBookSourceUniverse,
  insertCheckRow,
  latestRows,
  purgeBookSourceCheckData,
  rowToCheck,
  getTiming,
  LOG_MODULE,
  checkLogger,
  fetchWithRedirects,
  sleep,
});
const {
  probeBookSourceUrl,
  probeBookSourceEntry,
  combineBookSourceProbes,
  shouldNotifyBookSourceRun,
  buildBookSourceNotification,
  runLimitState,
  singleLimitState,
  finalizeSourceTimeout,
  notifyCompletedRun,
  latestMap,
  estimateBookSourceCheckScope,
  startBookSourceCheckRun,
  getBookSourceCheckRun,
  cancelBookSourceCheckRun,
  runSingleBookSourceCheck,
  getActiveRunState,
  publicRun,
  parseJsonArray,
  activeRuns,
} = createBookSourceRunDomain(RUN_DEPS);

export {
  probeBookSourceUrl,
  probeBookSourceEntry,
  combineBookSourceProbes,
  buildBookSourceNotification,
  estimateBookSourceCheckScope,
  startBookSourceCheckRun,
  getBookSourceCheckRun,
  cancelBookSourceCheckRun,
  runSingleBookSourceCheck,
};

const { getBookSourceCheckOverview, itemFromEntry } = createBookSourceOverviewDomain({
  buildBookSourceUniverse,
  latestSingleRows,
  rowIsExpired,
  rowToCheck,
  statusLabel,
  reasonLabel,
  safeHost,
  analyzeBookSourceTarget,
  latestMap,
  singleLimitState,
  runLimitState,
  getActiveRunState,
  publicRun,
  BOOK_SOURCE_CHECK_MAX_SOURCES,
  BOOK_SOURCE_CHECK_MAX_REQUESTS,
  getTiming,
});

const {
  getBookSourceCheckDetail,
  listBookSourceCheckRuns,
  previewBookSourceHealthAggregate,
  collectBookSourceUrls,
} = createBookSourceDetailDomain({
  buildBookSourceUniverse,
  rowToCheck,
  rowIsExpired,
  statusLabel,
  singleLimitState,
  publicRun,
  parseJsonArray,
  summarizeBookSourceHealthForUrls,
  itemFromEntry,
});

const { exportBookSourceCheckCsv, exportHost } = createBookSourceExportDomain({
  getBookSourceCheckOverview,
  statusLabel,
  BOOK_SOURCE_CHECK_MAX_SOURCES,
});

const { runBookSourceAutoTickForTest, startBookSourceChecks, stopBookSourceChecks } =
  createBookSourceAutoDomain({
    getActiveRunState,
    startBookSourceCheckRun,
    purgeBookSourceCheckData,
    markInterruptedBookSourceRuns,
    activeRuns,
    LOG_MODULE,
    checkLogger,
    getTiming,
  });

export {
  getBookSourceCheckOverview,
  getBookSourceCheckDetail,
  listBookSourceCheckRuns,
  previewBookSourceHealthAggregate,
  collectBookSourceUrls,
  exportBookSourceCheckCsv,
  purgeBookSourceCheckData,
  markInterruptedBookSourceRuns,
  runBookSourceAutoTickForTest,
  startBookSourceChecks,
  stopBookSourceChecks,
};

export const __test = {
  analyzeL1,
  analyzeL2,
  analyzeBookSourceTarget,
  detectBookSourceChallenge,
  parseBookSourceUserAgent,
  combineBookSourceProbes,
  shouldNotifyBookSourceRun,
  buildBookSourceNotification,
  hashOf,
  runLimitState,
  singleLimitState,
  finalizeSourceTimeout,
  buildBookSourceUniverse,
  insertCheckRow,
  latestRows,
  setBookSourceCheckTimingForTest,
  resetBookSourceCheckTimingForTest,
  notifyCompletedRun,
  exportHost,
};
