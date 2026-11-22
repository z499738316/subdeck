import { db, getSetting, setSetting } from './db.js';
import { HttpError } from './errors.js';
import { sha1 } from './infra/crypto.js';
import { readCheckSettings, CHECK_INTERVAL_HOURS } from './settings.js';
import { listSubscriptionDetails } from './substore.js';
import { PROBE_ERROR_CODES, classifyProbeError } from './modules/subscription-checks/probe/errors.js';
import { probeSubscriptionUrlWithDeps } from './modules/subscription-checks/probe/probe.js';
import { parseSubscriptionUserInfo } from './modules/subscription-checks/probe/userinfo.js';
import { createSubscriptionRunDomain } from './modules/subscription-checks/run/index.js';
import { moduleLogger } from './infra/logger.js';
import {
  dispatchEvent,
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

export function statusLabel(value) {
  return STATUS_LABELS[value] || '未知';
}

export function errorKindLabel(value) {
  return ERROR_KIND_LABELS[value] || '';
}

function nowIso() {
  return new Date().toISOString();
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

export {
  PROBE_ERROR_CODES,
  classifyProbeError,
  parseSubscriptionUserInfo,
};

function probeSubscriptionUrl(url, options = {}) {
  return probeSubscriptionUrlWithDeps(probeDeps, url, options);
}

export { probeSubscriptionUrl };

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

// 体检/调度/派发日志只记 runId/计数/去 URL 的错误信息
const LOG_MODULE = 'subscription-check';
const notifyLogger = moduleLogger(LOG_MODULE);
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

const runDomain = createSubscriptionRunDomain(
  Object.freeze({
    nowIso,
    firstUrlLine,
    hostOf,
    signatureOf,
    latestManualCheckAt,
    latestUserManualCheckAt,
    insertCheckRow,
    latestRowsByName,
    readCheckSettings,
    listSubscriptionDetails,
    getSetting,
    setSetting,
    probeSubscriptionUrl,
    parseSubscriptionUserInfo,
    rowToCheck,
    notifyThreshold,
    notifyLogger,
    LOG_MODULE,
    CHECK_INTERVAL_HOURS,
    PROBE_TIMEOUT_MS,
    MANUAL_COOLDOWN_MS,
    RUN_ALL_BUDGET_MS,
    AUTO_INITIAL_DELAY_MS,
    AUTO_TICK_MS,
    CONCURRENCY,
    RUN_STATE_TTL_MS,
    LAST_RUN_ALL_KEY,
    LAST_AUTO_KEY,
    runAllLimitState,
  })
);
const { activeNames, latestActiveRun, publicRunState } = runDomain;
export const {
  runSubscriptionCheck,
  startRunAll,
  getRun,
  purgeSubscriptionCheckData,
  renameSubscriptionCheckData,
  startSubscriptionChecks,
  stopSubscriptionChecks,
  runAutoTickForTest,
} = runDomain;

const probeDeps = Object.freeze({
  firstUrlLine,
  hostOf,
  sanitizeUserAgent,
  DEFAULT_SUBSCRIPTION_UA,
  PROBE_TIMEOUT_MS,
});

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
