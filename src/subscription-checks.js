import { db, getSetting, setSetting } from './db.js';
import { HttpError } from './errors.js';
import { sha1, randomToken } from './crypto.js';
import { readCheckSettings, CHECK_INTERVAL_HOURS } from './settings.js';
import { listSubscriptionDetails } from './substore.js';
import { assertSafeUrl } from './tvbox.js';
import { createLogger } from './infra/logger.js';
import {
  cancelPendingNotifications,
  clearNotificationEventState,
  dispatchEvent,
  renameNotificationEventState,
} from './notifications.js';

/*
 * D2 订阅体检（1.22.0）
 *
 * - 只探测「代理订阅」首个远程地址，GET 后收到响应头立即取消正文；
 * - 复用 assertSafeUrl 逐跳 SSRF 校验，本批不提供逐订阅内网放行；
 * - 结果只落库 host/状态/TTFB/流量字段/错误类别，不保存完整 URL；
 * - 手动与自动共用同一执行器，进程内保证同一订阅不并发；
 * - 通知派发只入队，不阻塞体检，也不改变体检结果。
 */

export const DEFAULT_SUBSCRIPTION_UA = 'clash.meta/v1.19.33';
const PROBE_TIMEOUT_MS = 10 * 1000;
const MANUAL_COOLDOWN_MS = 5 * 60 * 1000;
const RUN_ALL_BUDGET_MS = 90 * 1000;
const AUTO_INITIAL_DELAY_MS = 60 * 1000;
const AUTO_TICK_MS = 60 * 1000;
const CONCURRENCY = 3;
const HISTORY_LIMIT = 100;
const HISTORY_DAYS = 90;
const MAX_REDIRECTS = 5;
const RUN_STATE_TTL_MS = 10 * 60 * 1000;
const LAST_RUN_ALL_KEY = 'subscription_check_all_started_at';
const LAST_AUTO_KEY = 'subscription_check_auto_last_at';

const STATUS_LABELS = {
  ok: '正常',
  failed: '失败',
  unknown: '未知',
  local: '本地',
};

const ERROR_KIND_LABELS = {
  dns: 'DNS 解析失败',
  tls: 'TLS 握手失败',
  connect: '连接失败',
  timeout: '连接超时',
  http_4xx: 'HTTP 4xx',
  http_5xx: 'HTTP 5xx',
  redirects: '重定向次数过多',
  too_large: '响应过大',
  blocked_private: '已被安全策略阻止（内网/本机）',
  invalid_url: '订阅地址无效',
  engine_unavailable: '订阅引擎未就绪',
  incomplete: '未完成',
  secret_unavailable: '配置不可用',
};

/*
 * 脱敏错误码白名单（1.25.0）。
 * 只允许把下面这些底层网络/TLS 码写进 subscription_checks.error_code；
 * 其它异常码、异常 message、URL、路径、查询串与 token 一律不落库。
 * 分类可以读取更多原始码（只用于判断阶段），但落库值必须命中白名单。
 */
const TLS_ERROR_CODES = new Set([
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_UNTRUSTED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_HANDSHAKE_TIMEOUT',
  'ERR_TLS_INVALID_PROTOCOL_VERSION',
  'ERR_TLS_PROTOCOL_VERSION_CONFLICT',
  'ERR_SSL_WRONG_VERSION_NUMBER',
  'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION',
  'ERR_SSL_TLSV1_ALERT_UNKNOWN_CA',
  'ERR_SSL_PACKET_LENGTH_TOO_LONG',
  'EPROTO',
]);

const DNS_ERROR_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN']);

const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENETDOWN',
  'ENETRESET',
  'EPIPE',
  'EADDRNOTAVAIL',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CLOSED',
  'UND_ERR_ABORTED',
]);

export const PROBE_ERROR_CODES = new Set([
  ...TLS_ERROR_CODES,
  ...DNS_ERROR_CODES,
  ...NETWORK_ERROR_CODES,
]);

/* 具体连接错误优先于 undici 的包装码，便于测试与用户定位阶段。 */
const SPECIFIC_NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENETDOWN',
  'ENETRESET',
  'EPIPE',
  'EADDRNOTAVAIL',
]);

const activeNames = new Set();
const runs = new Map();
let autoTimer = null;
let autoInitialTimer = null;
let autoRunning = false;
let lastAutoAttemptAt = 0;

export function statusLabel(value) {
  return STATUS_LABELS[value] || '未知';
}

export function errorKindLabel(value) {
  return ERROR_KIND_LABELS[value] || '';
}

function nowIso() {
  return new Date().toISOString();
}

function clampText(value, max) {
  return String(value ?? '').trim().slice(0, max);
}

function firstUrlLine(value) {
  return (
    String(value || '')
      .split(/[\r\n]+/)
      .map((line) => line.trim())
      .find(Boolean) || ''
  );
}

function hostOf(value) {
  try {
    return new URL(value).host;
  } catch {
    return '';
  }
}

function sanitizeUserAgent(value) {
  return String(value || '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 512);
}

function signatureOf({ url, ua, noFlow }) {
  return sha1(
    JSON.stringify({
      url: firstUrlLine(url),
      ua: String(ua || '').trim(),
      noFlow: Boolean(noFlow),
    })
  );
}

/* ------------------------------------------------------------------ */
/* subscription-userinfo 解析                                          */
/* ------------------------------------------------------------------ */

function parseNonNegativeInt(value) {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const parsed = Number.parseInt(text, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * 解析 subscription-userinfo。缺失/非法字段返回 null，绝不补 0。
 * expire: 秒级时间戳；13 位按毫秒处理；0 表示无到期时间。
 */
export function parseSubscriptionUserInfo(raw) {
  const text = String(raw || '').trim();
  const result = {
    upload: null,
    download: null,
    total: null,
    expire: null,
    userinfoPresent: Boolean(text),
  };
  if (!text) return result;

  const fields = new Map();
  for (const part of text.split(/[;,]/)) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const key = part.slice(0, index).trim().toLowerCase();
    const value = part.slice(index + 1).trim();
    if (key) fields.set(key, value);
  }

  result.upload = parseNonNegativeInt(fields.get('upload'));
  result.download = parseNonNegativeInt(fields.get('download'));
  result.total = parseNonNegativeInt(fields.get('total'));
  const rawExpire = parseNonNegativeInt(fields.get('expire'));
  if (rawExpire !== null) {
    if (rawExpire === 0) result.expire = 0;
    else if (String(rawExpire).length >= 13) result.expire = rawExpire;
    else result.expire = rawExpire * 1000;
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* 探测                                                                */
/* ------------------------------------------------------------------ */

function classifySafeUrlError(err) {
  const message = String(err?.message || '');
  if (message.includes('内网') || message.includes('本地网络')) return 'blocked_private';
  if (message.includes('无法解析')) return 'dns';
  if (message.includes('不合法') || message.includes('只支持') || message.includes('账号密码')) {
    return 'invalid_url';
  }
  return 'invalid_url';
}

/** 收集异常链里的原始错误码，只用于分类，绝不直接落库。 */
function collectRawErrorCodes(err, out = [], depth = 0) {
  if (!err || depth > 4) return out;
  const code = String(err.code || '').toUpperCase();
  if (code) out.push(code);
  if (Array.isArray(err.errors)) {
    for (const nested of err.errors) collectRawErrorCodes(nested, out, depth + 1);
  }
  const cause = err.cause;
  if (cause && cause !== err) collectRawErrorCodes(cause, out, depth + 1);
  return out;
}

function isTlsCode(code) {
  if (TLS_ERROR_CODES.has(code)) return true;
  // 未列入白名单的同类错误码仍按 TLS 阶段归类，但不会落库。
  return (
    code.includes('CERT') ||
    code.includes('TLS') ||
    code.includes('SSL') ||
    code.startsWith('UNABLE_TO_')
  );
}

function pickStoredErrorCode(kind, rawCodes) {
  const whitelisted = rawCodes.filter((code) => PROBE_ERROR_CODES.has(code));
  if (!whitelisted.length) return '';
  if (kind === 'dns') {
    return whitelisted.find((code) => DNS_ERROR_CODES.has(code)) || '';
  }
  if (kind === 'tls') {
    return (
      whitelisted.find((code) => TLS_ERROR_CODES.has(code)) ||
      whitelisted.find((code) => isTlsCode(code)) ||
      ''
    );
  }
  // connect：优先记录具体的底层码，其次才是 undici 包装码。
  return (
    whitelisted.find((code) => SPECIFIC_NETWORK_CODES.has(code)) ||
    whitelisted.find((code) => NETWORK_ERROR_CODES.has(code)) ||
    ''
  );
}

/**
 * 把 fetch 异常映射到稳定 errorKind + 白名单 errorCode。
 * 分类边界（与 1.24.0 语义一致）：
 * - AbortError / TimeoutError（体检预算耗尽、未收到响应头）→ timeout；
 * - DNS 解析失败 → dns；
 * - 证书/握手类（CERT_*、ERR_TLS_*、ERR_SSL_*、UNABLE_TO_*、EPROTO）→ tls；
 * - ETIMEDOUT / UND_ERR_CONNECT_TIMEOUT 属于 TCP 连接阶段超时 → connect，
 *   由 errorCode 让界面细分「连接超时」，不归入整次体检预算超时的 timeout；
 * - 其它连接阶段失败 → connect，未知错误同样不得显示为正常。
 */
export function classifyProbeError(err) {
  const rawCodes = collectRawErrorCodes(err);
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
    return { kind: 'timeout', errorCode: pickStoredErrorCode('timeout', rawCodes) };
  }
  if (rawCodes.some((code) => DNS_ERROR_CODES.has(code))) {
    return { kind: 'dns', errorCode: pickStoredErrorCode('dns', rawCodes) };
  }
  if (rawCodes.some(isTlsCode)) {
    return { kind: 'tls', errorCode: pickStoredErrorCode('tls', rawCodes) };
  }
  return { kind: 'connect', errorCode: pickStoredErrorCode('connect', rawCodes) };
}

/**
 * 对单个订阅地址做只读探测。
 * 返回 status = ok | failed，失败时 kind 为稳定错误枚举。
 */
export async function probeSubscriptionUrl(
  url,
  { ua = '', allowPrivate = false, timeoutMs = PROBE_TIMEOUT_MS } = {}
) {
  const initial = firstUrlLine(url);
  const started = Date.now();
  const deadline = started + Math.max(1, Number(timeoutMs) || PROBE_TIMEOUT_MS);
  const host = hostOf(initial);
  const userAgent = sanitizeUserAgent(ua) || DEFAULT_SUBSCRIPTION_UA;

  let current;
  try {
    current = await assertSafeUrl(initial, { allowPrivate });
  } catch (err) {
    return {
      status: 'failed',
      kind: classifySafeUrlError(err),
      errorCode: '',
      httpStatus: 0,
      ttfbMs: 0,
      host,
      contentType: '',
      userinfo: parseSubscriptionUserInfo(''),
      redirects: 0,
    };
  }

  let redirects = 0;
  while (true) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return {
        status: 'failed',
        kind: 'timeout',
        errorCode: '',
        httpStatus: 0,
        ttfbMs: 0,
        host,
        contentType: '',
        userinfo: parseSubscriptionUserInfo(''),
        redirects,
      };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    let response;
    try {
      response = await fetch(current.href, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': userAgent },
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const classification = classifyProbeError(err);
      return {
        status: 'failed',
        kind: classification.kind,
        errorCode: classification.errorCode,
        httpStatus: 0,
        ttfbMs: 0,
        host,
        contentType: '',
        userinfo: parseSubscriptionUserInfo(''),
        redirects,
      };
    } finally {
      clearTimeout(timer);
    }

    const ttfbMs = Date.now() - started;
    const contentType = clampText(response.headers.get('content-type'), 200);

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (response.body) await response.body.cancel().catch(() => {});
      if (redirects >= MAX_REDIRECTS) {
        return {
          status: 'failed',
          kind: 'redirects',
          errorCode: '',
          httpStatus: response.status,
          ttfbMs,
          host,
          contentType,
          userinfo: parseSubscriptionUserInfo(''),
          redirects,
        };
      }
      const location = response.headers.get('location');
      if (!location) {
        return {
          status: 'failed',
          kind: 'redirects',
          errorCode: '',
          httpStatus: response.status,
          ttfbMs,
          host,
          contentType,
          userinfo: parseSubscriptionUserInfo(''),
          redirects,
        };
      }
      try {
        current = await assertSafeUrl(new URL(location, current).href, { allowPrivate });
      } catch (err) {
        return {
          status: 'failed',
          kind: classifySafeUrlError(err),
          errorCode: '',
          httpStatus: response.status,
          ttfbMs,
          host,
          contentType,
          userinfo: parseSubscriptionUserInfo(''),
          redirects,
        };
      }
      redirects += 1;
      continue;
    }

    // 收到最终响应头即取消正文，不下载订阅内容。
    if (response.body) await response.body.cancel().catch(() => {});
    const ok = response.status >= 200 && response.status < 300;
    return {
      status: ok ? 'ok' : 'failed',
      kind: ok ? '' : response.status >= 500 ? 'http_5xx' : 'http_4xx',
      errorCode: '',
      httpStatus: response.status,
      ttfbMs,
      host,
      contentType,
      userinfo: parseSubscriptionUserInfo(
        ok ? response.headers.get('subscription-userinfo') : ''
      ),
      redirects,
    };
  }
}

/* ------------------------------------------------------------------ */
/* 数据读写                                                            */
/* ------------------------------------------------------------------ */

function insertCheckRow({
  name,
  displayName,
  trigger,
  status,
  httpStatus,
  ttfbMs,
  errorKind,
  errorCode,
  host,
  contentType,
  userinfo,
  noFlow,
  signature,
}) {
  const at = nowIso();
  const info = db
    .prepare(
      `INSERT INTO subscription_checks
        (subscription_name, display_name, trigger, status, http_status, ttfb_ms,
         error_kind, error_code, host, content_type, upload, download, total, expire,
         userinfo_present, no_flow, config_signature, checked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      name,
      displayName,
      trigger,
      status,
      Number(httpStatus) || 0,
      Number(ttfbMs) || 0,
      errorKind,
      errorCode || '',
      host,
      contentType,
      userinfo.upload,
      userinfo.download,
      userinfo.total,
      userinfo.expire,
      userinfo.userinfoPresent ? 1 : 0,
      noFlow ? 1 : 0,
      signature,
      at,
      at
    );
  pruneHistory(name);
  return Number(info.lastInsertRowid);
}

function rowToCheck(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    name: row.subscription_name,
    displayName: row.display_name,
    trigger: row.trigger,
    status: row.status,
    statusLabel: statusLabel(row.status),
    httpStatus: Number(row.http_status),
    ttfbMs: Number(row.ttfb_ms),
    errorKind: row.error_kind,
    errorLabel: errorKindLabel(row.error_kind),
    errorCode: row.error_code || '',
    host: row.host,
    contentType: row.content_type,
    upload: row.upload === null ? null : Number(row.upload),
    download: row.download === null ? null : Number(row.download),
    total: row.total === null ? null : Number(row.total),
    expire: row.expire === null ? null : Number(row.expire),
    userinfoPresent: Boolean(row.userinfo_present),
    noFlow: Boolean(row.no_flow),
    configSignature: row.config_signature,
    checkedAt: row.checked_at,
  };
}

function latestRow(name) {
  return (
    db
      .prepare(
        'SELECT * FROM subscription_checks WHERE subscription_name = ? ORDER BY id DESC LIMIT 1'
      )
      .get(String(name)) || null
  );
}

function latestOkRow(name) {
  return (
    db
      .prepare(
        `SELECT * FROM subscription_checks
          WHERE subscription_name = ? AND status = 'ok'
          ORDER BY id DESC LIMIT 1`
      )
      .get(String(name)) || null
  );
}

function recentOkRows(name, limit = 10) {
  return db
    .prepare(
      `SELECT ttfb_ms FROM subscription_checks
        WHERE subscription_name = ? AND status = 'ok'
        ORDER BY id DESC LIMIT ?`
    )
    .all(String(name), limit);
}

function pruneHistory(name) {
  const cutoff = new Date(Date.now() - HISTORY_DAYS * 86400_000).toISOString();
  db.prepare(
    `DELETE FROM subscription_checks
      WHERE subscription_name = ?
        AND id NOT IN (
          SELECT id FROM subscription_checks
           WHERE subscription_name = ? ORDER BY id DESC LIMIT ?
        )`
  ).run(String(name), String(name), HISTORY_LIMIT);
  db.prepare(
    `DELETE FROM subscription_checks
      WHERE subscription_name = ?
        AND checked_at < ?
        AND id <> (
          SELECT id FROM subscription_checks
           WHERE subscription_name = ? ORDER BY id DESC LIMIT 1
        )`
  ).run(String(name), cutoff, String(name));
}

function latestManualCheckAt(name) {
  const row = db
    .prepare(
      `SELECT checked_at FROM subscription_checks
        WHERE subscription_name = ? AND trigger IN ('manual', 'all')
        ORDER BY id DESC LIMIT 1`
    )
    .get(String(name));
  return row ? row.checked_at : '';
}

function latestUserManualCheckAt(name) {
  const row = db
    .prepare(
      `SELECT checked_at FROM subscription_checks
        WHERE subscription_name = ? AND trigger = 'manual'
        ORDER BY id DESC LIMIT 1`
    )
    .get(String(name));
  return row ? row.checked_at : '';
}

/* ------------------------------------------------------------------ */
/* 阈值与展示                                                          */
/* ------------------------------------------------------------------ */

function usedBytes(check) {
  if (!check) return null;
  if (check.upload === null || check.upload === undefined) return null;
  if (check.download === null || check.download === undefined) return null;
  return check.upload + check.download;
}

function flowPercent(check) {
  const used = usedBytes(check);
  const total = check?.total;
  if (used === null || total === null || total === undefined || total <= 0) return null;
  return Math.round((used / total) * 1000) / 10;
}

function expireInfo(check, now) {
  if (!check || check.expire === null || check.expire === undefined) {
    return { value: null, known: false, expired: false, daysLeft: null };
  }
  if (check.expire === 0) {
    return { value: 0, known: true, expired: false, daysLeft: null, noExpiry: true };
  }
  const daysLeft = Math.ceil((check.expire - now) / 86400_000);
  return {
    value: check.expire,
    known: true,
    expired: check.expire <= now,
    daysLeft: Math.max(0, daysLeft),
  };
}

export function evaluateThreshold(check, settings = readCheckSettings(), now = Date.now()) {
  const empty = { flowHit: false, expireHit: false, any: false, reasons: [] };
  if (!check || check.status !== 'ok' || check.noFlow) return empty;
  const percent = flowPercent(check);
  const expire = expireInfo(check, now);
  const flowHit = percent !== null && percent >= settings.flowThreshold;
  const expireHit =
    expire.known &&
    !expire.noExpiry &&
    (expire.expired || (expire.daysLeft !== null && expire.daysLeft <= settings.expireDays));
  const reasons = [];
  if (flowHit) reasons.push(`流量已用 ${percent.toFixed(1)}%`);
  if (expireHit) {
    reasons.push(
      expire.expired ? '订阅已到期' : `订阅剩余 ${expire.daysLeft} 天到期`
    );
  }
  return { flowHit, expireHit, any: flowHit || expireHit, reasons };
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

function buildItem({
  subscription,
  latest,
  lastOk,
  settings,
  engineReady,
  now,
  running,
  lastSuccessAt,
}) {
  const name = subscription?.name || latest?.subscription_name || '';
  const displayName =
    subscription?.displayName || latest?.display_name || name;
  const source = subscription?.source || 'remote';
  const local = source === 'local';
  const noFlow = Boolean(subscription?.noFlow ?? latest?.no_flow);
  const host = latest?.host || subscription?.host || '';
  const currentSignature = subscription
    ? signatureOf({
        url: subscription.url,
        ua: subscription.ua,
        noFlow: subscription.noFlow,
      })
    : '';
  const configChanged = Boolean(
    engineReady && subscription && latest && currentSignature !== latest.config_signature
  );
  const latestCheck = rowToCheck(latest);
  const lastOkCheck = rowToCheck(lastOk);

  const ttfbRows = recentOkRows(name, 10);
  const medianTtfb = median(ttfbRows.map((row) => Number(row.ttfb_ms)).filter((v) => v >= 0));
  const medianSource = lastOkCheck || latestCheck;

  const traffic = {
    noFlow,
    present: Boolean(lastOkCheck?.userinfoPresent),
    upload: lastOkCheck?.upload ?? null,
    download: lastOkCheck?.download ?? null,
    used: usedBytes(lastOkCheck),
    total: lastOkCheck?.total ?? null,
    percent: flowPercent(lastOkCheck),
    stale: Boolean(lastOkCheck && latest && latest.status !== 'ok'),
    sourceAt: lastOkCheck?.checkedAt || '',
  };
  const expire = {
    ...expireInfo(lastOkCheck, now),
    stale: Boolean(lastOkCheck && latest && latest.status !== 'ok'),
    sourceAt: lastOkCheck?.checkedAt || '',
  };
  const threshold = configChanged || local
    ? { flowHit: false, expireHit: false, any: false, reasons: [] }
    : evaluateThreshold(lastOkCheck, settings, now);
  const ttfb = {
    recent: latestCheck && latestCheck.ttfbMs > 0 ? latestCheck.ttfbMs : lastOkCheck?.ttfbMs || null,
    median: medianTtfb,
    sampleCount: ttfbRows.length,
    sampleLimit: 10,
    medianAt: medianSource?.checkedAt || '',
  };

  let status = latestCheck?.status || 'unknown';
  if (local) status = 'local';
  else if (!latestCheck) status = 'unknown';
  else if (configChanged) status = 'unknown';
  let checkState = 'checked';
  if (local) checkState = 'local';
  else if (running) checkState = 'running';
  else if (!latestCheck) checkState = 'never';
  else if (configChanged) checkState = 'config_changed';
  else if (latestCheck.status === 'failed') checkState = 'failed';
  else if (latestCheck.status === 'unknown') checkState = 'unknown';

  const manualAt = latestManualCheckAt(name);
  const manualRemainingMs = manualAt
    ? MANUAL_COOLDOWN_MS - (now - Date.parse(manualAt))
    : 0;
  const rateLimit = {
    limited: manualRemainingMs > 0,
    retryAfterSeconds: manualRemainingMs > 0 ? Math.ceil(manualRemainingMs / 1000) : 0,
    nextAllowedAt:
      manualRemainingMs > 0
        ? new Date(Date.parse(manualAt) + MANUAL_COOLDOWN_MS).toISOString()
        : '',
  };

  return {
    name,
    displayName,
    remark: subscription?.remark || '',
    source,
    host,
    enabled: subscription ? subscription.enabled !== false : true,
    multiAddress: subscription
      ? String(subscription.url || '').split(/\r?\n/).filter((line) => line.trim()).length > 1
      : false,
    noFlow,
    engineReady,
    running,
    status,
    statusLabel: local ? '本地' : configChanged ? '配置已变更' : statusLabel(status),
    checkState,
    latest: latestCheck,
    lastSuccessAt,
    configChanged,
    currentSignature: configChanged ? '' : undefined,
    ttfb,
    traffic,
    expire,
    attention: threshold,
    rateLimit,
  };
}

/* ------------------------------------------------------------------ */
/* 概览 / 详情                                                         */
/* ------------------------------------------------------------------ */

export function runAllLimitState(now = Date.now()) {
  const stored = String(getSetting(LAST_RUN_ALL_KEY, '') || '');
  const last = Date.parse(stored) || 0;
  const remaining = last ? MANUAL_COOLDOWN_MS - (now - last) : 0;
  return {
    limited: remaining > 0,
    retryAfterSeconds: remaining > 0 ? Math.ceil(remaining / 1000) : 0,
    nextAllowedAt: remaining > 0 ? new Date(last + MANUAL_COOLDOWN_MS).toISOString() : '',
    lastRunAt: stored,
  };
}

function autoState(settings, now) {
  const stored = String(getSetting(LAST_AUTO_KEY, '') || '');
  const row = db
    .prepare(
      `SELECT checked_at FROM subscription_checks
        WHERE trigger = 'auto' ORDER BY id DESC LIMIT 1`
    )
    .get();
  const last = Math.max(Date.parse(stored) || 0, Date.parse(row?.checked_at || '') || 0);
  const intervalMs = settings.intervalHours * 3600_000;
  return {
    enabled: settings.autoEnabled,
    intervalHours: settings.intervalHours,
    lastRunAt: last ? new Date(last).toISOString() : '',
    nextRunAt: settings.autoEnabled && last ? new Date(last + intervalMs).toISOString() : '',
    dueInSeconds: settings.autoEnabled
      ? last
        ? Math.max(0, Math.ceil((last + intervalMs - now) / 1000))
        : AUTO_INITIAL_DELAY_MS / 1000
      : null,
  };
}

function latestRowsByName() {
  return db
    .prepare(
      `SELECT c.* FROM subscription_checks c
        JOIN (
          SELECT subscription_name, MAX(id) AS max_id
            FROM subscription_checks
           GROUP BY subscription_name
        ) latest ON latest.max_id = c.id
       ORDER BY c.subscription_name COLLATE NOCASE ASC`
    )
    .all();
}

function latestOkRowsByName() {
  const rows = db
    .prepare(
      `SELECT c.* FROM subscription_checks c
        JOIN (
          SELECT subscription_name, MAX(id) AS max_id
            FROM subscription_checks
           WHERE status = 'ok'
           GROUP BY subscription_name
        ) latest ON latest.max_id = c.id`
    )
    .all();
  return new Map(rows.map((row) => [row.subscription_name, row]));
}

function latestAnyCheckAt() {
  const row = db
    .prepare('SELECT checked_at FROM subscription_checks ORDER BY id DESC LIMIT 1')
    .get();
  return row?.checked_at || '';
}

/**
 * 体检看板数据。引擎不可用时回退到最近一次落库结果，页面仍可查看历史。
 */
export async function getSubscriptionCheckOverview({ now = Date.now() } = {}) {
  const settings = readCheckSettings();
  let subscriptions = [];
  let engineReady = true;
  try {
    subscriptions = await listSubscriptionDetails();
  } catch {
    engineReady = false;
  }

  const latestMap = new Map(latestRowsByName().map((row) => [row.subscription_name, row]));
  const okMap = latestOkRowsByName();
  const lastSuccessMap = new Map();
  for (const [name, row] of okMap) lastSuccessMap.set(name, row.checked_at);

  let items;
  if (engineReady) {
    items = subscriptions.map((subscription) => {
      const latest = latestMap.get(subscription.name) || null;
      const lastOk = okMap.get(subscription.name) || null;
      return buildItem({
        subscription,
        latest,
        lastOk,
        settings,
        engineReady: true,
        now,
        running: activeNames.has(subscription.name),
        lastSuccessAt: lastSuccessMap.get(subscription.name) || '',
      });
    });
  } else {
    // 引擎不可用时按历史记录列出，保证失败/历史不清空。
    items = latestRowsByName().map((latest) => {
      const name = latest.subscription_name;
      return buildItem({
        subscription: {
          name,
          displayName: latest.display_name,
          source: 'remote',
          url: '',
          ua: '',
          noFlow: Boolean(latest.no_flow),
          enabled: true,
        },
        latest,
        lastOk: okMap.get(name) || null,
        settings,
        engineReady: false,
        now,
        running: activeNames.has(name),
        lastSuccessAt: lastSuccessMap.get(name) || '',
      });
    });
  }

  // 6 个对外计数（总数/正常/失败/流量预警/即将到期/未体检）+ 既有字段全部保留，
  // 前端旧版本读 summary.attention 仍可用；新字段仅附加，不改旧口径。
  const summary = {
    total: items.length,
    ok: 0,
    failed: 0,
    unknown: 0,
    local: 0,
    attention: 0,
    flowWarn: 0,
    expireWarn: 0,
    never: 0,
    configChanged: 0,
    running: 0,
  };
  for (const item of items) {
    if (item.status === 'local') summary.local += 1;
    else if (item.status === 'ok') summary.ok += 1;
    else if (item.status === 'failed') summary.failed += 1;
    else summary.unknown += 1;
    if (item.attention.any) summary.attention += 1;
    if (item.attention.flowHit) summary.flowWarn += 1;
    if (item.attention.expireHit) summary.expireWarn += 1;
    if (item.checkState === 'never') summary.never += 1;
    if (item.checkState === 'config_changed') summary.configChanged += 1;
    if (item.running) summary.running += 1;
  }

  return {
    engineReady,
    items,
    summary,
    lastCheckedAt: latestAnyCheckAt(),
    settings: {
      autoEnabled: settings.autoEnabled,
      intervalHours: settings.intervalHours,
      flowThreshold: settings.flowThreshold,
      expireDays: settings.expireDays,
    },
    auto: autoState(settings, now),
    runAllLimit: runAllLimitState(now),
    activeRun: publicRunState(latestActiveRun()),
    generatedAt: new Date(now).toISOString(),
  };
}

/** 最近 10 条历史与当前订阅配置，供详情抽屉使用。 */
export async function getSubscriptionCheckDetail(name, { now = Date.now() } = {}) {
  const key = String(name || '').trim();
  if (!key) throw new HttpError(400, '订阅名称不能为空');
  const settings = readCheckSettings();
  let subscription = null;
  let engineReady = true;
  try {
    const list = await listSubscriptionDetails();
    subscription = list.find((item) => item.name === key) || null;
    if (!subscription) throw new HttpError(404, `订阅「${key}」不存在`);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) throw err;
    engineReady = false;
  }

  const latest = latestRow(key);
  if (!subscription && !latest) {
    throw new HttpError(404, `订阅「${key}」不存在`);
  }
  const lastOk = latestOkRow(key);
  const item = buildItem({
    subscription: subscription || {
      name: key,
      displayName: latest?.display_name || key,
      source: 'remote',
      url: '',
      ua: '',
      noFlow: Boolean(latest?.no_flow),
      enabled: true,
    },
    latest,
    lastOk,
    settings,
    engineReady,
    now,
    running: activeNames.has(key),
    lastSuccessAt: lastOk?.checked_at || '',
  });

  const historyRows = db
    .prepare(
      `SELECT * FROM subscription_checks
        WHERE subscription_name = ?
        ORDER BY id DESC LIMIT 10`
    )
    .all(key);
  const currentSignature = subscription
    ? signatureOf({
        url: subscription.url,
        ua: subscription.ua,
        noFlow: subscription.noFlow,
      })
    : '';

  return {
    engineReady,
    item: {
      ...item,
      multiAddress: subscription
        ? String(subscription.url || '').split(/\r?\n/).filter((line) => line.trim()).length > 1
        : item.multiAddress,
      firstHost: hostOf(firstUrlLine(subscription?.url || '')),
      htmlWarning: Boolean(
        lastOk?.status === 'ok' &&
          String(lastOk?.content_type || '').toLowerCase().includes('text/html')
      ),
    },
    history: historyRows.map((row) => ({
      ...rowToCheck(row),
      configChanged: Boolean(
        engineReady && currentSignature && row.config_signature !== currentSignature
      ),
    })),
    settings: {
      flowThreshold: settings.flowThreshold,
      expireDays: settings.expireDays,
      autoEnabled: settings.autoEnabled,
      intervalHours: settings.intervalHours,
    },
    hint: '正常只代表可拉取，不代表节点可用。',
  };
}

/* ------------------------------------------------------------------ */
/* 单条体检                                                            */
/* ------------------------------------------------------------------ */

function manualLimitError(name, now) {
  const at = latestManualCheckAt(name);
  if (!at) return null;
  const remaining = MANUAL_COOLDOWN_MS - (now - Date.parse(at));
  if (remaining <= 0) return null;
  return new HttpError(429, '该订阅 5 分钟内只能手动体检一次', {
    retryAfterSeconds: Math.ceil(remaining / 1000),
    nextAllowedAt: new Date(Date.parse(at) + MANUAL_COOLDOWN_MS).toISOString(),
  });
}

const scoped = (logger) => logger.child({ module: 'subscription-check' }); const notifyLogger = scoped(createLogger()); // 体检/调度/派发日志只记 runId/计数/去 URL 的错误信息
const errText = (err) => String(err?.message ?? err).replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url]').slice(0, 200);
function notifyThreshold(name, displayName, check) {
  const settings = readCheckSettings();
  const threshold = evaluateThreshold(check, settings);
  if (!threshold.any) return;
  const parts = [];
  if (threshold.flowHit) {
    const used = usedBytes(check);
    const percent = flowPercent(check);
    parts.push(`流量已用 ${percent.toFixed(1)}%`);
    if (used !== null && check.total) {
      parts.push(`（${used}/${check.total} 字节）`);
    }
  }
  if (threshold.expireHit) {
    const expire = expireInfo(check, Date.now());
    parts.push(expire.expired ? '订阅已到期' : `订阅剩余 ${expire.daysLeft} 天到期`);
  }
  dispatchEvent({
    eventType: 'subscription_threshold',
    eventKey: name,
    objectName: name,
    title: `订阅需关注：${displayName || name}`,
    message: `订阅「${displayName || name}」${parts.join('，')}。请及时处理。`,
  });
}

/**
 * 执行一次体检并落库。trigger: manual | all | auto。
 * 手动 5 分钟限频只对 manual/all 生效；自动不占用手动额度。
 */
export async function runSubscriptionCheck(
  name,
  {
    trigger = 'manual',
    timeoutMs = PROBE_TIMEOUT_MS,
    skipNotify = false,
    // 仅测试注入（allowPrivate/notify/logger）；HTTP 入口永远使用默认值，不提供逐订阅放行。
    allowPrivate = false, notify = notifyThreshold, logger = notifyLogger,
  } = {}
) {
  const key = String(name || '').trim();
  if (!key) throw new HttpError(400, '订阅名称不能为空');
  const now = Date.now();
  if (trigger === 'manual' || trigger === 'all') {
    const limited = manualLimitError(key, now);
    if (limited) throw limited;
  }
  if (activeNames.has(key)) {
    throw new HttpError(409, `订阅「${key}」正在体检中，请稍后再试`);
  }

  // 先占位再 await，确保同一订阅的并发请求只有一次能进入探测。
  activeNames.add(key);
  try {
    let subscription = null;
    try {
      const list = await listSubscriptionDetails();
      subscription = list.find((item) => item.name === key) || null;
    } catch {
      throw new HttpError(503, '订阅引擎未就绪，无法发起体检');
    }
    if (!subscription) throw new HttpError(404, `订阅「${key}」不存在`);
    if (subscription.source === 'local') {
      throw new HttpError(400, '本地订阅没有上游地址，无需体检');
    }

    const url = firstUrlLine(subscription.url);
    const signature = signatureOf(subscription);
    const probe = await probeSubscriptionUrl(url, {
      ua: subscription.ua,
      allowPrivate: Boolean(allowPrivate),
      timeoutMs: Math.min(PROBE_TIMEOUT_MS, Math.max(1, timeoutMs)),
    });
    const noFlow = Boolean(subscription.noFlow);
    if (noFlow) {
      // noFlow：不解析 userinfo、不触发阈值，TTFB/可用性照常记录。
      probe.userinfo = parseSubscriptionUserInfo('');
    }
    const id = insertCheckRow({
      name: key,
      displayName: subscription.displayName || key,
      trigger,
      status: probe.status,
      httpStatus: probe.httpStatus,
      ttfbMs: probe.ttfbMs,
      errorKind: probe.kind,
      errorCode: probe.errorCode,
      host: probe.host || hostOf(url),
      contentType: probe.contentType,
      userinfo: probe.userinfo,
      noFlow,
      signature,
    });
    const check = rowToCheck(
      db.prepare('SELECT * FROM subscription_checks WHERE id = ?').get(id)
    );
    if (probe.status === 'ok' && !noFlow && !skipNotify) {
      try {
        notify(key, subscription.displayName || key, {
          ...check,
          status: 'ok',
          noFlow: false,
        });
      } catch (err) { // 通知入队失败不能影响体检结果；只记订阅名与去 URL 的错误信息，防路径 token 入日志。
        scoped(logger).warn('订阅阈值提醒派发失败', { subscription: key, error: errText(err) });
      }
    }
    return {
      ok: probe.status === 'ok',
      check,
      notice: subscription.enabled === false ? '该订阅已停用，仅执行了手动体检' : '',
      multiAddress:
        String(subscription.url || '').split(/\r?\n/).filter((line) => line.trim()).length > 1,
    };
  } finally {
    activeNames.delete(key);
  }
}

/* ------------------------------------------------------------------ */
/* 全部体检 / 自动体检                                                  */
/* ------------------------------------------------------------------ */

function publicRunState(state) {
  if (!state) return null;
  return {
    runId: state.runId,
    trigger: state.trigger,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    finished: state.finished,
    total: state.total,
    done: state.done,
    ok: state.ok,
    failed: state.failed,
    incomplete: state.incomplete,
    skippedRecent: state.skippedRecent,
    items: state.items.map((item) => ({ ...item })),
  };
}

function latestActiveRun() {
  let latest = null;
  for (const state of runs.values()) {
    if (!latest || Date.parse(state.startedAt) > Date.parse(latest.startedAt)) latest = state;
  }
  return latest;
}

function pruneRuns(now = Date.now()) {
  for (const [runId, state] of runs) {
    if (state.finished && now - Date.parse(state.finishedAt || state.startedAt) > RUN_STATE_TTL_MS) {
      runs.delete(runId);
    }
  }
}

function createRunState(trigger, total, extra = {}) {
  const startedAt = nowIso();
  return {
    runId: `${Date.now().toString(36)}-${randomToken(4)}`,
    trigger,
    startedAt,
    finishedAt: '',
    finished: false,
    total,
    done: 0,
    ok: 0,
    failed: 0,
    incomplete: 0,
    skippedRecent: extra.skippedRecent || 0,
    items: extra.items || [],
  };
}

async function runBatch(nameList, { trigger, deadlineAt, state = null }) {
  const queue = [...nameList];
  const worker = async () => {
    while (queue.length) {
      if (Date.now() >= deadlineAt) break;
      const entry = queue.shift();
      const item = state?.items.find((candidate) => candidate.name === entry.name);
      if (item) item.status = 'running';
      const remaining = deadlineAt - Date.now();
      if (remaining < 200) {
        if (item) item.status = 'incomplete';
        if (state) {
          state.incomplete += 1;
          state.done += 1;
        }
        continue;
      }
      try {
        const result = await runSubscriptionCheck(entry.name, {
          trigger,
          timeoutMs: Math.min(PROBE_TIMEOUT_MS, remaining),
          skipNotify: false,
        });
        if (item) {
          item.status = result.ok ? 'ok' : 'failed';
          item.errorKind = result.check?.errorKind || '';
          item.errorCode = result.check?.errorCode || '';
        }
        if (state) {
          state.done += 1;
          if (result.ok) state.ok += 1;
          else state.failed += 1;
        }
      } catch (err) {
        const skipped = err instanceof HttpError && (err.status === 409 || err.status === 404);
        if (item) {
          item.status = skipped ? 'skipped' : 'failed';
          item.reason = skipped ? err.message : '体检异常';
        }
        if (state) {
          state.done += 1;
          if (skipped) state.incomplete += 1;
          else state.failed += 1;
        }
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, Math.max(1, nameList.length)) }, () => worker())
  );
  while (queue.length) {
    const entry = queue.shift();
    const item = state?.items.find((candidate) => candidate.name === entry.name);
    if (item) item.status = 'incomplete';
    if (state) {
      state.incomplete += 1;
      state.done += 1;
    }
  }
  if (state) {
    state.finished = true;
    state.finishedAt = nowIso();
  }
}

/** 手动“全部体检”：立即返回 runId，后台并发 3、总预算 90s。 */
export async function startRunAll({ now = Date.now(), logger = notifyLogger } = {}) {
  const limit = runAllLimitState(now);
  if (limit.limited) {
    throw new HttpError(429, '全部体检 5 分钟内只能发起一次', {
      retryAfterSeconds: limit.retryAfterSeconds,
      nextAllowedAt: limit.nextAllowedAt,
    });
  }
  // 先写入 5 分钟限频键再 await，避免并发请求同时通过检查。
  setSetting(LAST_RUN_ALL_KEY, new Date(now).toISOString());
  let subscriptions;
  try {
    subscriptions = await listSubscriptionDetails();
  } catch {
    // 引擎不可用不算一次成功发起，恢复原值允许用户重试。
    setSetting(LAST_RUN_ALL_KEY, limit.lastRunAt || '');
    throw new HttpError(503, '订阅引擎未就绪，无法发起体检');
  }

  const items = [];
  let skippedRecent = 0;
  for (const subscription of subscriptions) {
    if (subscription.source === 'local' || !subscription.enabled) continue;
    const manualAt = latestUserManualCheckAt(subscription.name);
    if (manualAt && now - Date.parse(manualAt) < MANUAL_COOLDOWN_MS) {
      skippedRecent += 1;
      continue;
    }
    items.push({
      name: subscription.name,
      displayName: subscription.displayName || subscription.name,
      status: 'pending',
      errorKind: '',
      errorCode: '',
      reason: '',
    });
  }

  pruneRuns(now);
  const state = createRunState('all', items.length, { skippedRecent, items });
  runs.set(state.runId, state);
  const deadlineAt = now + RUN_ALL_BUDGET_MS;
  runBatch(
    items.map((item) => ({ name: item.name })),
    { trigger: 'all', deadlineAt, state }
  ).catch((err) => {
    state.finished = true;
    state.finishedAt = nowIso();
    scoped(logger).warn('全部体检失败', { runId: state.runId, done: state.done, total: state.total, error: errText(err) });
  });
  return publicRunState(state);
}

export function getRun(runId) {
  pruneRuns();
  const state = runs.get(String(runId));
  if (!state) throw new HttpError(404, '体检任务不存在或已过期');
  return publicRunState(state);
}

/* ------------------------------------------------------------------ */
/* 生命周期：删除/重命名清理、自动调度                                  */
/* ------------------------------------------------------------------ */

export function purgeSubscriptionCheckData(name) {
  const key = String(name || '').trim();
  if (!key) return;
  db.prepare('DELETE FROM subscription_checks WHERE subscription_name = ?').run(key);
  clearNotificationEventState('subscription_threshold', key);
  cancelPendingNotifications('subscription_threshold', key);
}

export function renameSubscriptionCheckData(oldName, newName) {
  const from = String(oldName || '').trim();
  const to = String(newName || '').trim();
  if (!from || !to || from === to) return;
  db.prepare(
    'UPDATE subscription_checks SET subscription_name = ? WHERE subscription_name = ?'
  ).run(to, from);
  renameNotificationEventState('subscription_threshold', from, to, to);
}

function autoDue(settings, now) {
  if (!settings.autoEnabled) return false;
  const stored = String(getSetting(LAST_AUTO_KEY, '') || '');
  const row = db
    .prepare(
      `SELECT checked_at FROM subscription_checks
        WHERE trigger = 'auto' ORDER BY id DESC LIMIT 1`
    )
    .get();
  const last = Math.max(Date.parse(stored) || 0, Date.parse(row?.checked_at || '') || 0);
  if (!last) return now - lastAutoAttemptAt >= AUTO_INITIAL_DELAY_MS;
  return now - last >= settings.intervalHours * 3600_000;
}

async function runAutoBatch(now) {
  if (autoRunning) return;
  autoRunning = true;
  lastAutoAttemptAt = now;
  try {
    const settings = readCheckSettings();
    if (!settings.autoEnabled) return;
    let subscriptions;
    try {
      subscriptions = await listSubscriptionDetails();
    } catch {
      return; // 引擎未就绪：跳过，下轮再试。
    }
    const latestMap = new Map(latestRowsByName().map((row) => [row.subscription_name, row]));
    const candidates = subscriptions
      .filter(
        (subscription) =>
          subscription.source === 'remote' &&
          subscription.enabled &&
          !activeNames.has(subscription.name)
      )
      .sort((a, b) => {
        const aAt = Date.parse(latestMap.get(a.name)?.checked_at || '') || 0;
        const bAt = Date.parse(latestMap.get(b.name)?.checked_at || '') || 0;
        return aAt - bAt;
      });
    if (!candidates.length) return;
    setSetting(LAST_AUTO_KEY, new Date(now).toISOString());
    await runBatch(
      candidates.map((item) => ({ name: item.name })),
      { trigger: 'auto', deadlineAt: Date.now() + RUN_ALL_BUDGET_MS }
    );
  } finally {
    autoRunning = false;
  }
}

async function autoTick() {
  const now = Date.now();
  const settings = readCheckSettings();
  if (!autoDue(settings, now)) return;
  await runAutoBatch(now);
}
const safeAutoTick = (logger) => autoTick().catch((err) => scoped(logger).warn('自动体检失败', { error: errText(err) })); // 异常只记日志，不中断定时器

/** 启动自动体检调度：首轮至少延迟 60s，之后每分钟检查一次是否到期。 */
export function startSubscriptionChecks({ logger = notifyLogger } = {}) {
  if (autoTimer) return () => stopSubscriptionChecks();
  lastAutoAttemptAt = 0;
  autoInitialTimer = setTimeout(() => {
    autoInitialTimer = null;
    safeAutoTick(logger);
  }, AUTO_INITIAL_DELAY_MS);
  if (typeof autoInitialTimer.unref === 'function') autoInitialTimer.unref();
  autoTimer = setInterval(() => safeAutoTick(logger), AUTO_TICK_MS);
  if (typeof autoTimer.unref === 'function') autoTimer.unref();
  return () => stopSubscriptionChecks();
}

export function stopSubscriptionChecks() {
  if (autoInitialTimer) {
    clearTimeout(autoInitialTimer);
    autoInitialTimer = null;
  }
  if (autoTimer) {
    clearInterval(autoTimer);
    autoTimer = null;
  }
}

/** 测试辅助：按调度入口同样的方式执行一次自动体检判定（生产代码不调用）。 */
export async function runAutoTickForTest({ logger = notifyLogger } = {}) {
  await safeAutoTick(logger);
}

export const __test = {
  CONCURRENCY,
  MANUAL_COOLDOWN_MS,
  RUN_ALL_BUDGET_MS,
  HISTORY_LIMIT,
  HISTORY_DAYS,
  CHECK_INTERVAL_HOURS,
  signatureOf,
  flowPercent,
  usedBytes,
  expireInfo,
};
