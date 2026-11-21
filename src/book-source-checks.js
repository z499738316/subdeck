import { createHash } from 'node:crypto';
import { db, findResourceById, listResourcesByKind } from './db.js';
import { HttpError } from './errors.js';
import { sha1 } from './infra/crypto.js';
import {
  LEGADO_BOOK_SOURCE_KIND,
  mergeBookSources,
  parseBookSourceDocument,
} from './legado.js';
import { readBookSourceCheckSettings } from './settings.js';
import { errText, moduleLogger } from './infra/logger.js';
import { sleep } from './modules/book-source-checks/fetch/outcome.js';
import { createBookSourceFetch } from './modules/book-source-checks/fetch/redirects.js';
import { createBookSourceRunDomain } from './modules/book-source-checks/run/start.js';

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

/**
 * 按聚合配置还原公开链接使用的合并后书源条目（与 buildBookSourceAggregateContent 同序同去重）。
 * 只用于预览统计；解析失败时返回空数组。
 */
function mergedBookSourceItems(mode, resourceIds) {
  let resources;
  if (mode === 'selected') {
    resources = [];
    const seen = new Set();
    for (const raw of Array.isArray(resourceIds) ? resourceIds : []) {
      const id = Number(raw);
      if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
      seen.add(id);
      const resource = findResourceById(id);
      if (resource && resource.kind === LEGADO_BOOK_SOURCE_KIND) resources.push(resource);
    }
  } else {
    resources = listResourcesByKind(LEGADO_BOOK_SOURCE_KIND);
  }
  try {
    return JSON.parse(mergeBookSources(resources, { label: '书源订阅' }).content);
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------------ */
/* 保留策略                                                            */
/* ------------------------------------------------------------------ */

export function purgeBookSourceCheckData(now = Date.now()) {
  const cutoff90 = isoFrom(now - 90 * 24 * 3600 * 1000);
  const cutoff180 = isoFrom(now - 180 * 24 * 3600 * 1000);
  let deleted = 0;

  const oldRows = db
    .prepare('SELECT id FROM book_source_checks WHERE checked_at < ? LIMIT 500')
    .all(cutoff180);
  if (oldRows.length) {
    deleteIds('book_source_checks', oldRows.map((row) => row.id));
    deleted += oldRows.length;
  }

  if (deleted < 500) {
    const extra = db
      .prepare(
        `SELECT id FROM (
           SELECT id, checked_at,
             ROW_NUMBER() OVER (PARTITION BY source_hash ORDER BY id DESC) AS rn
           FROM book_source_checks
         )
         WHERE rn > 10 OR (rn > 1 AND checked_at < ?)
         LIMIT ?`
      )
      .all(cutoff90, 500 - deleted);
    if (extra.length) {
      deleteIds('book_source_checks', extra.map((row) => row.id));
      deleted += extra.length;
    }
  }

  let deletedRuns = 0;
  const oldRuns = db
    .prepare('SELECT run_id FROM book_source_check_runs WHERE started_at < ? LIMIT 500')
    .all(cutoff180);
  if (oldRuns.length) {
    const stmt = db.prepare('DELETE FROM book_source_check_runs WHERE run_id = ?');
    for (const row of oldRuns) stmt.run(row.run_id);
    deletedRuns += oldRuns.length;
  }
  if (deletedRuns < 500) {
    const extraRuns = db
      .prepare(
        `SELECT run_id FROM (
           SELECT run_id, ROW_NUMBER() OVER (ORDER BY started_at DESC, run_id DESC) AS rn
           FROM book_source_check_runs
         )
         WHERE rn > 50
         LIMIT ?`
      )
      .all(500 - deletedRuns);
    if (extraRuns.length) {
      const stmt = db.prepare('DELETE FROM book_source_check_runs WHERE run_id = ?');
      for (const row of extraRuns) stmt.run(row.run_id);
      deletedRuns += extraRuns.length;
    }
  }
  return { checks: deleted, runs: deletedRuns };
}

function deleteIds(table, ids) {
  if (!ids.length) return;
  const stmt = db.prepare(`DELETE FROM ${table} WHERE id = ?`);
  for (const id of ids) stmt.run(id);
}

/** 进程重启：把未完成批次标记为中断，不自动续跑。 */
export function markInterruptedBookSourceRuns(now = Date.now()) {
  const info = db
    .prepare(
      `UPDATE book_source_check_runs
       SET interrupted = 1,
           finished_at = ?,
           not_started = MAX(0, total - checked),
           duration_ms = CASE
             WHEN started_at IS NULL THEN 0
             ELSE ? - CAST(strftime('%s', started_at) AS INTEGER) * 1000
           END
       WHERE finished_at IS NULL`
    )
    .run(isoFrom(now), now);
  return Number(info.changes) || 0;
}

/* ------------------------------------------------------------------ */
/* fetch/run 域接线（S4-17）                                           */
/* ------------------------------------------------------------------ */

// 批次/派发日志只记 runId/计数/去 URL 的错误信息，防路径 token 入日志；错误摘要额外把控制字符换空格
const LOG_MODULE = 'book-source-check';
const checkLogger = moduleLogger(LOG_MODULE);

// timing 是根门面唯一单主状态；fetch/run 域经 getTiming 活引用读取，
// set/resetBookSourceCheckTimingForTest 替换对象后域内立即生效（禁止 import 期快照）。
const FETCH_DEPS = Object.freeze({
  safeHost,
  detectBookSourceChallenge,
  getTiming: () => timing,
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
  getTiming: () => timing,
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


/* ------------------------------------------------------------------ */
/* 看板、详情、历史                                                    */
/* ------------------------------------------------------------------ */

function itemFromEntry(entry, health, singleLimit) {
  if (entry.disabled) {
    return {
      hash: entry.hash,
      name: entry.name,
      group: entry.group,
      host: safeHost(entry.url),
      collections: entry.collections,
      disabled: true,
      status: 'disabled',
      statusLabel: '不参与',
      reasonCode: '',
      reasonLabel: '',
      stage: '',
      probeLevel: 'site',
      httpStatusL1: 0,
      httpStatusL2: 0,
      attemptsL1: 0,
      attemptsL2: 0,
      redirects: 0,
      elapsedMs: 0,
      bodyBytes: 0,
      truncated: false,
      checkedAt: '',
      trigger: '',
      expired: false,
      probeable: false,
      singleLimited: false,
      singleCheckNextAllowedAt: '',
    };
  }
  const target = analyzeBookSourceTarget(entry.item);
  if (!health) {
    return {
      hash: entry.hash,
      name: entry.name,
      group: entry.group,
      host: safeHost(entry.url),
      collections: entry.collections,
      disabled: false,
      status: 'unchecked',
      statusLabel: '未体检',
      reasonCode: '',
      reasonLabel: '',
      stage: '',
      probeLevel: target.probeLevel,
      httpStatusL1: 0,
      httpStatusL2: 0,
      attemptsL1: 0,
      attemptsL2: 0,
      redirects: 0,
      elapsedMs: 0,
      bodyBytes: 0,
      truncated: false,
      checkedAt: '',
      trigger: '',
      expired: false,
      probeable: target.probeable,
      singleLimited: singleLimit.limited,
      singleCheckNextAllowedAt: singleLimit.limited ? singleLimit.nextAllowedAt : '',
    };
  }
  const check = rowToCheck(health.row);
  return {
    ...check,
    hash: entry.hash,
    name: entry.name,
    group: entry.group,
    host: health.row.host || safeHost(entry.url),
    collections: entry.collections,
    disabled: false,
    statusLabel: statusLabel(check.status),
    reasonLabel: reasonLabel(check.reasonCode),
    expired: health.expired,
    probeable: target.probeable,
    singleLimited: singleLimit.limited,
    singleCheckNextAllowedAt: singleLimit.limited ? singleLimit.nextAllowedAt : '',
  };
}

function buildScopeView({ collectionId = 0, now = Date.now() } = {}) {
  const resources = listResourcesByKind(LEGADO_BOOK_SOURCE_KIND);
  const allCollections = [];
  for (const resource of resources) {
    allCollections.push({
      id: resource.id,
      name: resource.name,
      enabled: Boolean(resource.enabled),
    });
  }
  const selectedIds = collectionId ? [Number(collectionId)] : [];
  const universe = buildBookSourceUniverse({
    resourceIds: selectedIds.length ? selectedIds : null,
    includeDisabledResources: selectedIds.length > 0,
  });
  const latest = latestMap();
  const singles = new Map();
  for (const row of latestSingleRows()) singles.set(row.source_hash, rowIsExpired(row) ? null : row);
  const items = universe.sources.map((entry) => {
    const row = latest.get(entry.hash);
    const health = row ? { row, expired: rowIsExpired(row, now) } : null;
    const single = singles.get(entry.hash);
    const singleLimit = single ? singleLimitState(entry.hash, now) : { limited: false, nextAllowedAt: '' };
    return itemFromEntry(entry, health, singleLimit);
  });
  return { universe, items, allCollections };
}

function computeSummary(items, universe) {
  const activeItems = items.filter((item) => !item.disabled);
  const counts = { pass: 0, suspect: 0, unknown: 0, unchecked: 0 };
  let expired = 0;
  let lastCheckedAt = '';
  for (const item of activeItems) {
    if (item.status === 'unchecked') counts.unchecked += 1;
    else counts[item.status] = (counts[item.status] || 0) + 1;
    if (item.checkedAt) {
      if (!lastCheckedAt || Date.parse(item.checkedAt) > Date.parse(lastCheckedAt)) {
        lastCheckedAt = item.checkedAt;
      }
    }
    if (item.expired) expired += 1;
  }
  const collections = universe.collections;
  return {
    collections: collections.length,
    enabledCollections: collections.filter((collection) => collection.enabled).length,
    sourceTotal: activeItems.length,
    probeableTotal: activeItems.filter((item) => item.probeable).length,
    disabledSources: items.length - activeItems.length,
    passed: counts.pass,
    suspect: counts.suspect,
    unknown: counts.unknown,
    unchecked: counts.unchecked,
    expired,
    lastCheckedAt,
    parseErrorCount: universe.parseErrorCount,
    parseErrors: collections
      .filter((collection) => collection.parseError)
      .map((collection) => ({ id: collection.id, name: collection.name, reason: 'resource_parse_error' })),
  };
}

function filterItems(items, { status = 'all', q = '' } = {}) {
  const keyword = String(q || '').trim().toLowerCase();
  const wanted = ['pass', 'suspect', 'unknown', 'unchecked'].includes(status) ? status : 'all';
  return items.filter((item) => {
    if (item.disabled) {
      if (wanted !== 'all') return false;
    } else if (wanted !== 'all' && item.status !== wanted) {
      return false;
    }
    if (keyword) {
      const haystack = [item.name, item.host, ...(item.collections || []).map((collection) => collection.name)]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });
}

function sortItems(items) {
  return [...items].sort((a, b) => {
    const aAt = Date.parse(a.checkedAt || '') || 0;
    const bAt = Date.parse(b.checkedAt || '') || 0;
    if (aAt !== bAt) return aAt - bAt;
    return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN');
  });
}

export function getBookSourceCheckOverview({
  status = 'all',
  collectionId = 0,
  q = '',
  page = 1,
  pageSize = 50,
  now = Date.now(),
} = {}) {
  const view = buildScopeView({ collectionId, now });
  const summary = computeSummary(view.items, view.universe);
  const filtered = sortItems(filterItems(view.items, { status, q }));
  const size = Math.min(50, Math.max(1, Number(pageSize) || 50));
  const pageCount = Math.max(1, Math.ceil(filtered.length / size));
  const current = Math.min(pageCount, Math.max(1, Number(page) || 1));
  const start = (current - 1) * size;
  const settings = readBookSourceCheckSettings();
  const active = getActiveRunState();
  const lastRun = db
    .prepare('SELECT * FROM book_source_check_runs ORDER BY started_at DESC LIMIT 1')
    .get();
  const lastFinishedRun = db
    .prepare(
      'SELECT * FROM book_source_check_runs WHERE finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 1'
    )
    .get();
  return {
    summary: {
      ...summary,
      scope: { mode: collectionId ? 'collection' : 'all', collectionId: Number(collectionId) || 0 },
      autoEnabled: settings.bookSourceCheckAutoEnabled,
      autoIntervalHours: settings.bookSourceCheckIntervalHours,
      lastRun: lastRun ? publicRun(lastRun) : null,
      lastFinishedRun: lastFinishedRun ? publicRun(lastFinishedRun) : null,
    },
    items: filtered.slice(start, start + size),
    page: current,
    pageSize: size,
    total: filtered.length,
    pageCount,
    collections: view.allCollections,
    activeRun: active && !active.finished ? publicRun(null, active) : null,
    rateLimit: runLimitState(now),
    limits: {
      maxSources: BOOK_SOURCE_CHECK_MAX_SOURCES,
      maxRequests: BOOK_SOURCE_CHECK_MAX_REQUESTS,
      concurrency: 4,
      hostIntervalMs: timing.hostIntervalMs,
      requestTimeoutMs: timing.requestTimeoutMs,
      sourceBudgetMs: timing.sourceBudgetMs,
      runBudgetMs: timing.runBudgetMs,
    },
  };
}

/* ------------------------------------------------------------------ */
/* 清单导出（D3 CSV）                                                  */
/* ------------------------------------------------------------------ */

/*
 * 导出与弹窗列表同源：行数据是“每书源最新结果”，不是某个 run 的历史快照，
 * 因此不按 run_id 过滤；runId 只用于校验批次存在、文件名与审计。
 * 导出只读数据库，不写结果、不写日志正文，最多 200 行。
 */
const EXPORT_COLUMNS = [
  '合集',
  '书源名称',
  'host',
  '状态',
  '原因码',
  '原因说明',
  '探测级别',
  'L1 HTTP',
  'L2 HTTP',
  '耗时(ms)',
  '最近检查时间',
];
const EXPORT_STATUS_VALUES = new Set(['all', 'pass', 'suspect', 'unknown', 'unchecked']);
const EXPORT_FORMULA_TRIGGERS = new Set(['=', '+', '-', '@', '\t', '\r']);

function normalizeExportStatus(value) {
  const text = String(value ?? '');
  return EXPORT_STATUS_VALUES.has(text) ? text : 'all';
}

function normalizeExportCollectionId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

/** CSV 单元格：整格双引号、内部引号翻倍、公式注入前置单引号。 */
function csvCell(value) {
  let text = String(value ?? '');
  if (text && EXPORT_FORMULA_TRIGGERS.has(text.charAt(0))) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

/** host 列只输出小写 hostname：防御性去掉协议、userinfo、端口、路径与 query。 */
function exportHost(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  let hostname;
  try {
    const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
    hostname = new URL(candidate).hostname;
  } catch {
    hostname = raw
      .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
      .replace(/^[^/@]*@/, '')
      .split(/[/?#]/)[0]
      .replace(/:\d+$/, '')
      .replace(/^\[|\]$/g, '');
  }
  return String(hostname || '')
    .toLowerCase()
    .replace(/[\s\u0000-\u001f\u007f]/g, ''); // eslint-disable-line no-control-regex -- 有意匹配 C0 控制字符与 DEL（及空白）
}

/** 文件名时间戳固定按 Asia/Shanghai（UTC+8）生成。 */
function exportShanghaiStamp(now) {
  const ms = Number(now);
  const date = new Date(Number.isFinite(ms) ? ms : Date.now());
  const shifted = new Date(date.getTime() + 8 * 3600 * 1000);
  const pad = (value) => String(value).padStart(2, '0');
  return (
    `${shifted.getUTCFullYear()}${pad(shifted.getUTCMonth() + 1)}${pad(shifted.getUTCDate())}` +
    `-${pad(shifted.getUTCHours())}${pad(shifted.getUTCMinutes())}`
  );
}

function safeRunIdForFile(runId) {
  return String(runId ?? '').replace(/[^A-Za-z0-9._-]/g, '') || 'run';
}

function exportFilterHash(filter) {
  return createHash('sha256').update(JSON.stringify(filter)).digest('hex').slice(0, 16);
}

function exportRowCells(item) {
  const collectionNames = (item.collections || [])
    .map((collection) => collection.name)
    .filter(Boolean);
  return [
    collectionNames.length ? collectionNames.join('、') : item.group || '',
    item.name || '',
    exportHost(item.host),
    item.disabled ? '已停用' : item.statusLabel || statusLabel(item.status),
    item.reasonCode || '',
    item.reasonLabel || '',
    item.probeLevel === 'site_search' ? '站点+搜索' : '仅站点',
    // HTTP 0 表示没拿到状态码，输出空串避免与真实状态混淆。
    Number(item.httpStatusL1) ? String(Number(item.httpStatusL1)) : '',
    Number(item.httpStatusL2) ? String(Number(item.httpStatusL2)) : '',
    String(Number(item.elapsedMs) || 0),
    item.checkedAt || '',
  ];
}

/**
 * 复用 overview 的筛选/排序结果。overview 的 pageSize 上限是 50（列表分页契约），
 * 因此这里按页收集到 200 行上限，保证导出行与列表筛选一致且不丢行。
 */
function collectExportItems({ status, collectionId, q, now }) {
  const first = getBookSourceCheckOverview({
    status,
    collectionId,
    q,
    page: 1,
    pageSize: BOOK_SOURCE_CHECK_MAX_SOURCES,
    now,
  });
  const total = Number(first.total) || 0;
  if (total <= 0) return [];
  const limit = Math.min(total, BOOK_SOURCE_CHECK_MAX_SOURCES);
  const items = [];
  const seen = new Set();
  const append = (list) => {
    for (const item of list || []) {
      if (items.length >= limit) return;
      const key = item.hash || `${item.name}|${item.host}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
  };
  append(first.items);
  let page = Number(first.page) || 1;
  const pageCount = Math.max(1, Number(first.pageCount) || 1);
  while (items.length < limit && page < pageCount) {
    page += 1;
    const next = getBookSourceCheckOverview({
      status,
      collectionId,
      q,
      page,
      pageSize: BOOK_SOURCE_CHECK_MAX_SOURCES,
      now,
    });
    if (!next.items?.length) break;
    append(next.items);
  }
  return items;
}

/**
 * D3 导出当前筛选结果为 CSV。
 * 失败：批次不存在 404 run_not_found；无行 409 export_empty。
 */
export function exportBookSourceCheckCsv({
  runId,
  status = 'all',
  collectionId = 0,
  q = '',
  now = Date.now(),
} = {}) {
  const id = String(runId ?? '').trim();
  if (!id) throw new HttpError(404, '体检批次不存在', { code: 'run_not_found' });
  const run = db.prepare('SELECT run_id FROM book_source_check_runs WHERE run_id = ?').get(id);
  if (!run) throw new HttpError(404, '体检批次不存在', { code: 'run_not_found' });

  const normalizedStatus = normalizeExportStatus(status);
  const normalizedCollectionId = normalizeExportCollectionId(collectionId);
  const keyword = String(q ?? '');
  const items = collectExportItems({
    status: normalizedStatus,
    collectionId: normalizedCollectionId,
    q: keyword,
    now,
  });
  if (!items.length) {
    throw new HttpError(409, '当前筛选没有可导出的结果', { code: 'export_empty' });
  }

  const lines = [EXPORT_COLUMNS.map(csvCell).join(',')];
  for (const item of items) lines.push(exportRowCells(item).map(csvCell).join(','));
  const stamp = exportShanghaiStamp(now);
  return {
    runId: id,
    rowCount: items.length,
    filename: `book-source-checks-${safeRunIdForFile(id)}-${stamp}.csv`,
    csv: `\uFEFF${lines.join('\r\n')}\r\n`,
    filterHash: exportFilterHash({
      status: normalizedStatus,
      collectionId: normalizedCollectionId,
      q: keyword,
    }),
  };
}

export function getBookSourceCheckDetail(hash, { now = Date.now() } = {}) {
  const universe = buildBookSourceUniverse({ resourceIds: null, includeDisabledResources: true });
  const entry = universe.sources.find((candidate) => candidate.hash === String(hash));
  if (!entry) throw new HttpError(404, '书源不存在或已从合集移除');
  const rows = db
    .prepare('SELECT * FROM book_source_checks WHERE source_hash = ? ORDER BY id DESC LIMIT 10')
    .all(String(hash));
  const latest = rows[0] || null;
  const single = db
    .prepare(
      `SELECT * FROM book_source_checks WHERE source_hash = ? AND trigger = 'single'
       ORDER BY id DESC LIMIT 1`
    )
    .get(String(hash));
  const singleLimit = single
    ? singleLimitState(entry.hash, now)
    : { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  const history = rows.map((row) => {
    const check = rowToCheck(row);
    return {
      id: check.id,
      status: check.status,
      statusLabel: statusLabel(check.status),
      reasonCode: check.reasonCode,
      reasonLabel: check.reasonLabel,
      probeLevel: check.probeLevel,
      elapsedMs: check.elapsedMs,
      checkedAt: check.checkedAt,
      trigger: check.trigger,
      httpStatusL1: check.httpStatusL1,
      httpStatusL2: check.httpStatusL2,
    };
  });
  const item = itemFromEntry(
    entry,
    latest ? { row: latest, expired: rowIsExpired(latest, now) } : null,
    singleLimit
  );
  return {
    ...item,
    history,
    singleRateLimit: singleLimit,
  };
}

export function listBookSourceCheckRuns(limit = 10) {
  const size = Math.min(50, Math.max(1, Number(limit) || 10));
  return db
    .prepare('SELECT * FROM book_source_check_runs ORDER BY started_at DESC LIMIT ?')
    .all(size)
    .map((row) => {
      const run = publicRun(row);
      return {
        ...run,
        scopeResourceIds: parseJsonArray(row.scope_resource_ids),
        skippedResources: parseJsonArray(row.skipped_resources),
        statusLabel: row.interrupted
          ? '中断'
          : row.timed_out
            ? '超时'
            : row.cancelled
              ? '已取消'
              : row.not_started > 0
                ? '部分完成'
                : '已完成',
      };
    });
}

/* ------------------------------------------------------------------ */
/* 聚合健康过滤                                                        */
/* ------------------------------------------------------------------ */

/** 供聚合预览/保存警告使用；不抛错。 */
export function previewBookSourceHealthAggregate({ mode = 'all', resourceIds = [], healthFilter = 'all' } = {}) {
  try {
    const normalizedFilter = healthFilter === 'reachable' ? 'reachable' : 'all';
    if (mode === 'selected' && (!Array.isArray(resourceIds) || resourceIds.length === 0)) {
      return {
        healthFilter: normalizedFilter,
        stats: { merged: 0, excluded: 0, retained: 0, unknown: 0, unchecked: 0, expired: 0, resources: 0 },
        warnings: ['所选合集没有可体检的书源。'],
      };
    }
    const universe = buildBookSourceUniverse({
      resourceIds: mode === 'selected' ? resourceIds : null,
      includeDisabledResources: false,
    });
    // 与公开正文使用同一份合并结果，保证 excluded/retained 统计一致。
    const items = mergedBookSourceItems(mode, resourceIds);
    const result = summarizeBookSourceHealthForUrls(items);
    const warnings = [];
    const checked = items.length - result.unchecked;
    if (!checked) warnings.push('尚无体检结果，链接会包含全部书源；建议先体检。');
    if (normalizedFilter === 'reachable' && result.retained === 0 && items.length > 0) {
      warnings.push('过滤后 0 条；保存后公开链接返回 502（不会返回空数组）。');
    }
    if (universe.parseErrorCount) {
      warnings.push(`${universe.parseErrorCount} 个合集内容无法解析，已跳过。`);
    }
    return {
      healthFilter: normalizedFilter,
      stats: { ...result, resources: universe.collections.length },
      warnings,
    };
  } catch {
    return {
      healthFilter: healthFilter === 'reachable' ? 'reachable' : 'all',
      stats: { merged: 0, excluded: 0, retained: 0, unknown: 0, unchecked: 0, expired: 0, resources: 0 },
      warnings: ['无法预估聚合内容，仍可保存。'],
    };
  }
}

/** 从聚合配置提取当前范围内合并后的书源地址（供预览）。 */
export function collectBookSourceUrls(mode, resourceIds) {
  const universe = buildBookSourceUniverse({
    resourceIds: mode === 'selected' ? resourceIds : null,
    includeDisabledResources: false,
  });
  return universe.sources.filter((entry) => !entry.disabled).map((entry) => entry.url);
}

/* ------------------------------------------------------------------ */
/* 自动体检                                                            */
/* ------------------------------------------------------------------ */

let autoTimer = null;
let autoInitialTimer = null;
let autoTickRunning = false;

function latestAutoRun() {
  return db
    .prepare(
      "SELECT * FROM book_source_check_runs WHERE trigger = 'auto' ORDER BY started_at DESC LIMIT 1"
    )
    .get();
}

export async function runBookSourceAutoTickForTest({ now = Date.now(), logger } = {}) {
  return runAutoTick(now, logger);
}

async function runAutoTick(now = Date.now(), logger = checkLogger) {
  if (autoTickRunning) return { skipped: 'busy' };
  autoTickRunning = true;
  try {
    const settings = readBookSourceCheckSettings();
    if (!settings.bookSourceCheckAutoEnabled) return { skipped: 'disabled' };
    const active = getActiveRunState();
    if (active && !active.finished) return { skipped: 'active' };
    const last = latestAutoRun();
    if (last) {
      const started = Date.parse(last.started_at) || 0;
      if (now - started < settings.bookSourceCheckIntervalHours * 3600 * 1000) {
        return { skipped: 'interval' };
      }
    }
    const run = await startBookSourceCheckRun({ scope: { mode: 'all' }, trigger: 'auto', now, logger });
    return { started: true, run };
  } catch (err) {
    if (err instanceof HttpError && err.status === 400) return { skipped: 'empty' };
    moduleLogger(LOG_MODULE, logger).warn('书源自动体检跳过', {
      error: errText(err, { stripControl: true }),
    });
    return { skipped: 'error' };
  } finally {
    autoTickRunning = false;
  }
}

export function startBookSourceChecks() {
  markInterruptedBookSourceRuns();
  purgeBookSourceCheckData();
  if (autoInitialTimer || autoTimer) return;
  autoInitialTimer = setTimeout(() => {
    autoInitialTimer = null;
    runAutoTick().catch(() => {});
    autoTimer = setInterval(() => {
      runAutoTick().catch(() => {});
    }, timing.autoTickMs);
    autoTimer.unref?.();
  }, timing.autoInitialDelayMs);
  autoInitialTimer.unref?.();
}

export function stopBookSourceChecks() {
  if (autoInitialTimer) clearTimeout(autoInitialTimer);
  if (autoTimer) clearInterval(autoTimer);
  autoInitialTimer = null;
  autoTimer = null;
  for (const state of activeRuns.values()) {
    state.cancelled = true;
    state.controller.abort();
  }
}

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
