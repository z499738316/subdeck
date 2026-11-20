import { db } from './db.js';
import { HttpError } from './errors.js';
import { encryptSecret, decryptSecret } from './infra/crypto.js';
import { clearNotificationEventState } from './modules/notifications/event-state.js';
export { clearNotificationEventState } from './modules/notifications/event-state.js';
import { BARK_LEVELS } from './modules/notifications/normalize/readers.js';
import {
  NEW_CHANNEL_TYPES,
  normalizeChannelFields,
} from './modules/notifications/normalize/index.js';
export {
  BARK_DEFAULT_SERVER,
  NTFY_DEFAULT_SERVER,
  SIGNING_SECRET_MAX,
  SIGNING_SECRET_MIN,
} from './modules/notifications/normalize/index.js';
import {
  cancelQueuedDeliveries,
  dispatchEventWithDeps,
  hasPendingDeliveryWork,
} from './modules/notifications/delivery/queue.js';
import { sleep } from './modules/notifications/delivery/timing.js';
export {
  resetNotificationTimingForTest,
  setNotificationTimingForTest,
} from './modules/notifications/delivery/timing.js';
import { ERROR_MESSAGES, errorReason } from './modules/notifications/delivery/errors.js';
export { errorReason } from './modules/notifications/delivery/errors.js';
import {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  buildChannelRequestWithDeps,
} from './modules/notifications/delivery/request.js';
export {
  PUSHPLUS_ENDPOINT,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
} from './modules/notifications/delivery/request.js';
import { deliverOnceWithDeps } from './modules/notifications/delivery/deliver.js';

/*
 * D5 通知底座（1.22.0）
 *
 * 设计原则：
 * - 发送异步化：主流程（来源同步、订阅体检）只调用 dispatchEvent()，
 *   函数只做“筛选渠道 + 入队”，不等待网络；
 * - 失败隔离：任何发送错误都被吸收为发送记录，不向调用方抛出；
 * - 安全：所有地址逐跳复用 assertSafeUrl；默认阻止内网/本机，渠道显式开启
 *   才放行；URL、token、设备 key、鉴权头值整体 AES-256-GCM 加密；
 * - 接口/页面只返回掩码，日志与通知正文不含完整 URL/token。
 *
 * S4-15：渠道输入归一化移至 src/modules/notifications/normalize/，
 * 事件派发/请求构造/单次投递及其队列状态移至 src/modules/notifications/delivery/，
 * 两个私有目录只被本门面引用；本文件保留 CRUD、公开投影/掩码/审计、
 * 发送记录与测试通知，公共导出名称/类型/参数个数不变。
 */

export const NOTIFICATION_TYPES = ['feishu', 'pushplus', 'webhook', 'ntfy', 'bark', 'gotify'];
export const NOTIFICATION_EVENTS = [
  'source_sync_failed',
  'subscription_threshold',
  'book_source_check_failed',
  'ai_gateway_error_burst',
  'tvbox_check_failed',
  'mcp_check_failed',
  'mcp_tools_changed',
  'ai_budget_alert',
];
export const NOTIFICATION_MAX_CHANNELS = 10;
export const LEGACY_TYPE_LABEL = '旧类型（已下线）';
export const FEISHU_WEBHOOK_PREFIX = 'https://open.feishu.cn/open-apis/bot/v2/hook/';
const NTFY_OFFICIAL_HOST = 'ntfy.sh';
const BARK_OFFICIAL_HOST = 'api.day.app';
const DELIVERY_RETENTION_DAYS = 30;
const RESERVED_WEBHOOK_HEADERS = [SIGNATURE_HEADER.toLowerCase(), TIMESTAMP_HEADER.toLowerCase()];

const EVENT_LABELS = {
  source_sync_failed: '来源同步失败',
  subscription_threshold: '订阅阈值',
  book_source_check_failed: '书源大面积失效',
  ai_gateway_error_burst: 'AI 网关批量报错',
  tvbox_check_failed: 'TVBox 体检失败',
  mcp_check_failed: 'MCP 巡检失败',
  mcp_tools_changed: 'MCP 工具变更',
  ai_budget_alert: 'AI 预算告警',
  test: '测试',
};

const TYPE_LABELS = {
  feishu: '飞书群机器人',
  pushplus: 'PushPlus',
  webhook: 'Webhook',
  ntfy: 'ntfy',
  bark: 'Bark',
  gotify: 'Gotify',
};

/* ------------------------------------------------------------------ */
/* 数据库与序列化                                                      */
/* ------------------------------------------------------------------ */

function nowIso() {
  return new Date().toISOString();
}

function clampText(value, max) {
  const text = String(value ?? '').trim();
  return text.length > max ? text.slice(0, max) : text;
}

function parseConfig(row) {
  if (!row?.config_encrypted) return null;
  const plain = decryptSecret(row.config_encrypted);
  if (!plain) return null;
  try {
    const parsed = JSON.parse(plain);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function urlOrigin(value) {
  try {
    const parsed = new URL(String(value || ''));
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

function urlHostname(value) {
  try {
    return new URL(String(value || '')).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** 官方 host 不允许访问内网，忽略历史 allow_private 与本次输入。 */
export function isOfficialChannelHost(type, value) {
  const host = urlHostname(value);
  if (type === 'ntfy') return host === NTFY_OFFICIAL_HOST;
  if (type === 'bark') return host === BARK_OFFICIAL_HOST;
  return false;
}

/** 只显示协议 + host，路径/query 与密钥一律 ****。 */
export function maskChannelTarget(config) {
  const origin = urlOrigin(config?.url);
  return origin ? `${origin}/****` : '';
}

/** 固定官方 host 的渠道使用固定掩码，不依赖保存的完整 URL。 */
function fixedTarget(type, config) {
  if (type === 'feishu') return 'https://open.feishu.cn/****';
  if (type === 'pushplus') return 'https://www.pushplus.plus/****';
  if (type === 'ntfy' && isOfficialChannelHost('ntfy', config?.url)) {
    return 'https://ntfy.sh/****';
  }
  if (type === 'bark' && isOfficialChannelHost('bark', config?.url)) {
    return 'https://api.day.app/****';
  }
  return '';
}

function hasSecret(type, config) {
  if (!config) return false;
  if (type === 'feishu') return Boolean(config.url);
  if (type === 'pushplus') return Boolean(config.token);
  if (type === 'webhook') return Boolean(config.headerValue);
  if (type === 'ntfy') return Boolean(config.token);
  if (type === 'bark') return Boolean(config.key);
  if (type === 'gotify') return Boolean(config.token);
  return false;
}

function channelAllowPrivate(type, stored, config) {
  if (isOfficialChannelHost(type, config?.url)) return false;
  return Boolean(stored);
}

export function isSupportedType(type) {
  return NOTIFICATION_TYPES.includes(type);
}

export function publicChannel(row) {
  if (!row) return null;
  const config = parseConfig(row);
  const events = parseEvents(row.events);
  const legacy = !isSupportedType(row.type);
  const configAvailable = Boolean(config);
  let meta = {};
  if (config && row.type === 'webhook') {
    meta = {
      headerName: String(config.headerName || ''),
      hasSigningSecret: Boolean(config.signingSecret),
      hasHeaderValue: Boolean(config.headerValue),
    };
  } else if (config && row.type === 'ntfy') {
    const priority = Number(config.priority);
    meta = {
      priority: Number.isInteger(priority) && priority >= 1 && priority <= 5 ? priority : 3,
      tags: Array.isArray(config.tags)
        ? config.tags.slice(0, 10).map((tag) => String(tag).slice(0, 32))
        : [],
    };
  } else if (config && row.type === 'bark') {
    meta = {
      group: String(config.group || '').slice(0, 64),
      sound: String(config.sound || '').slice(0, 64),
      level: BARK_LEVELS.includes(config.level) ? config.level : 'active',
    };
  } else if (config && row.type === 'gotify') {
    const priority = Number(config.priority);
    meta = {
      priority: Number.isInteger(priority) && priority >= 0 && priority <= 10 ? priority : 5,
    };
  }
  return {
    id: Number(row.id),
    name: row.name,
    type: row.type,
    typeLabel: legacy ? LEGACY_TYPE_LABEL : TYPE_LABELS[row.type] || row.type,
    legacy,
    sendable: !legacy && configAvailable,
    enabled: legacy ? false : Boolean(row.enabled),
    events,
    allowPrivate: legacy ? false : channelAllowPrivate(row.type, row.allow_private, config),
    configAvailable,
    maskedTarget: config ? fixedTarget(row.type, config) || maskChannelTarget(config) : '',
    hasSecret: !legacy && hasSecret(row.type, config),
    meta,
    lastTestAt: row.last_test_at || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseEvents(value) {
  try {
    const list = JSON.parse(value || '[]');
    if (!Array.isArray(list)) return [];
    return list.filter((item) => NOTIFICATION_EVENTS.includes(item));
  } catch {
    return [];
  }
}

export function listChannels() {
  const rows = db.prepare('SELECT * FROM notification_channels ORDER BY id ASC').all();
  return rows.map(publicChannel);
}

export function getChannel(id) {
  const row = db.prepare('SELECT * FROM notification_channels WHERE id = ?').get(Number(id));
  return row ? publicChannel(row) : null;
}

function getChannelRow(id) {
  return db.prepare('SELECT * FROM notification_channels WHERE id = ?').get(Number(id)) || null;
}

/**
 * 审计专用状态：安全展示值 + 仅用于比较的原始秘密字段。
 * 调用方只能把 mask/状态交给 audit-detail；targetRaw/tokenRaw 等绝不可序列化。
 */
export function channelAuditState(idOrRow) {
  const row = idOrRow && typeof idOrRow === 'object' ? idOrRow : getChannelRow(idOrRow);
  if (!row) return null;
  const config = parseConfig(row);
  const type = String(row.type || '');
  const headerName = config && type === 'webhook' ? String(config.headerName || '').trim() : '';
  return {
    id: Number(row.id),
    name: String(row.name || ''),
    type,
    enabled: Boolean(row.enabled),
    events: parseEvents(row.events),
    allowPrivate: channelAllowPrivate(type, row.allow_private, config),
    configAvailable: Boolean(config),
    targetMask: config ? fixedTarget(type, config) || maskChannelTarget(config) : '',
    targetRaw: config && typeof config.url === 'string' ? config.url : '',
    headerName,
    headerValueRaw:
      config && type === 'webhook' && typeof config.headerValue === 'string'
        ? config.headerValue
        : '',
    tokenRaw: config && type === 'pushplus' && typeof config.token === 'string' ? config.token : '',
    signingSecretRaw:
      config && type === 'webhook' && typeof config.signingSecret === 'string'
        ? config.signingSecret
        : '',
    // 仅用于审计比较的秘密原文，绝不序列化到接口/日志。
    ntfyTokenRaw: config && type === 'ntfy' && typeof config.token === 'string' ? config.token : '',
    barkKeyRaw: config && type === 'bark' && typeof config.key === 'string' ? config.key : '',
    gotifyTokenRaw:
      config && type === 'gotify' && typeof config.token === 'string' ? config.token : '',
  };
}

/* ------------------------------------------------------------------ */
/* 渠道校验（S4-15 归一化域：normalize/，公共入口签名不变）            */
/* ------------------------------------------------------------------ */

const NOTIFY_NORMALIZE_DEPS = Object.freeze({
  NOTIFICATION_EVENTS,
  clampText,
  isOfficialChannelHost,
  isSupportedType,
  reservedWebhookHeaders: RESERVED_WEBHOOK_HEADERS,
});

export function normalizeChannelInput(input = {}, existing = null) {
  return normalizeChannelFields(input, existing, NOTIFY_NORMALIZE_DEPS);
}

function assertUniqueName(name, excludeId = null) {
  const row = db.prepare('SELECT id FROM notification_channels WHERE name = ?').get(name);
  if (row && Number(row.id) !== Number(excludeId)) {
    throw new HttpError(409, '渠道名称已存在');
  }
}

function assertChannelLimit() {
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM notification_channels').get();
  if (Number(count) >= NOTIFICATION_MAX_CHANNELS) {
    throw new HttpError(400, `最多只能配置 ${NOTIFICATION_MAX_CHANNELS} 个通知渠道`);
  }
}

export function createChannel(input = {}) {
  assertChannelLimit();
  const { errors, value } = normalizeChannelInput(input, null);
  if (errors.length) throw new HttpError(400, errors[0], { errors });
  assertUniqueName(value.name);
  const now = nowIso();
  const result = db
    .prepare(
      `INSERT INTO notification_channels
        (name, type, enabled, events, allow_private, config_encrypted, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      value.name,
      value.type,
      value.enabled ? 1 : 0,
      JSON.stringify(value.events),
      value.allowPrivate ? 1 : 0,
      encryptSecret(JSON.stringify(value.config)),
      now,
      now,
    );
  return getChannel(result.lastInsertRowid);
}

export function updateChannel(id, input = {}) {
  const row = getChannelRow(id);
  if (!row) throw new HttpError(404, '通知渠道不存在');
  const existingConfig = parseConfig(row);
  const existing = {
    type: row.type,
    name: row.name,
    enabled: Boolean(row.enabled),
    events: parseEvents(row.events),
    allowPrivate: Boolean(row.allow_private),
    config: existingConfig,
  };
  // 旧配置无法解密时，要求重新填写必填项；否则沿用可用的旧配置。
  const { errors, value } = normalizeChannelInput(input, existing);
  if (errors.length) throw new HttpError(400, errors[0], { errors });
  assertUniqueName(value.name, row.id);
  db.prepare(
    `UPDATE notification_channels
        SET name = ?, type = ?, enabled = ?, events = ?, allow_private = ?,
            config_encrypted = ?, updated_at = ?
      WHERE id = ?`,
  ).run(
    value.name,
    value.type,
    value.enabled ? 1 : 0,
    JSON.stringify(value.events),
    value.allowPrivate ? 1 : 0,
    encryptSecret(JSON.stringify(value.config)),
    nowIso(),
    Number(row.id),
  );
  return getChannel(row.id);
}

export function setChannelEnabled(id, enabled) {
  const row = getChannelRow(id);
  if (!row) throw new HttpError(404, '通知渠道不存在');
  if (!isSupportedType(row.type)) {
    throw new HttpError(400, '旧类型渠道不可启用，请先转换类型或删除');
  }
  db.prepare('UPDATE notification_channels SET enabled = ?, updated_at = ? WHERE id = ?').run(
    enabled ? 1 : 0,
    nowIso(),
    Number(row.id),
  );
  return getChannel(row.id);
}

export function deleteChannel(id) {
  const row = getChannelRow(id);
  if (!row) throw new HttpError(404, '通知渠道不存在');
  db.prepare('DELETE FROM notification_channels WHERE id = ?').run(Number(row.id));
  // 历史发送记录保留（channel_id 不再有外键约束）。
  return true;
}

/* ------------------------------------------------------------------ */
/* 发送记录                                                            */
/* ------------------------------------------------------------------ */

function recordDelivery({
  eventType,
  objectName,
  channelId = null,
  channelName = '',
  result,
  reason = '',
  attempts = 0,
  durationMs = 0,
}) {
  const info = db
    .prepare(
      `INSERT INTO notification_deliveries
        (created_at, event_type, object_name, channel_id, channel_name,
         result, reason, attempts, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      nowIso(),
      String(eventType || ''),
      clampText(objectName, 200),
      channelId === null || channelId === undefined ? null : Number(channelId),
      clampText(channelName, 100),
      String(result || 'failed'),
      clampText(reason, 200),
      Number(attempts) || 0,
      Number(durationMs) || 0,
    );
  pruneDeliveries();
  return Number(info.lastInsertRowid);
}

function pruneDeliveries() {
  const cutoff = new Date(Date.now() - DELIVERY_RETENTION_DAYS * 86400_000).toISOString();
  db.prepare('DELETE FROM notification_deliveries WHERE created_at < ?').run(cutoff);
  // 保留最近 200 条，页面只展示 100 条/30 天。
  db.prepare(
    `DELETE FROM notification_deliveries
      WHERE id NOT IN (SELECT id FROM notification_deliveries ORDER BY id DESC LIMIT 200)`,
  ).run();
}

export function listDeliveries({ limit = 100 } = {}) {
  const max = Math.min(Math.max(Number(limit) || 100, 1), 100);
  const cutoff = new Date(Date.now() - DELIVERY_RETENTION_DAYS * 86400_000).toISOString();
  const rows = db
    .prepare(
      `SELECT * FROM notification_deliveries
        WHERE created_at >= ?
        ORDER BY id DESC LIMIT ?`,
    )
    .all(cutoff, max);
  const { count } = db
    .prepare('SELECT COUNT(*) AS count FROM notification_deliveries WHERE created_at >= ?')
    .get(cutoff);
  return {
    items: rows.map((row) => ({
      id: Number(row.id),
      createdAt: row.created_at,
      eventType: row.event_type,
      eventLabel: EVENT_LABELS[row.event_type] || row.event_type,
      objectName: row.object_name,
      channelId: row.channel_id === null ? null : Number(row.channel_id),
      channelName: row.channel_name,
      result: row.result,
      reason: row.reason,
      attempts: Number(row.attempts),
      durationMs: Number(row.duration_ms),
    })),
    total: Number(count),
    days: DELIVERY_RETENTION_DAYS,
  };
}

/* ------------------------------------------------------------------ */
/* 事件级限频（旧事件默认 24 小时；AI 网关批量报错显式 30 分钟）      */
/* ------------------------------------------------------------------ */

function readEventState(eventType, eventKey) {
  return (
    db
      .prepare('SELECT * FROM notification_event_state WHERE event_type = ? AND event_key = ?')
      .get(eventType, eventKey) || null
  );
}

/** 删除订阅时清理尚未发送的提醒任务（已入队但还没轮到的）。 */
export function cancelPendingNotifications(eventType, objectName) {
  cancelQueuedDeliveries(eventType, objectName);
}

export function renameNotificationEventState(eventType, oldKey, newKey, objectName) {
  if (!oldKey || !newKey || oldKey === newKey) return;
  const row = readEventState(eventType, oldKey);
  if (!row) return;
  clearNotificationEventState(eventType, newKey);
  db.prepare(
    'UPDATE notification_event_state SET event_key = ?, object_name = ? WHERE event_type = ? AND event_key = ?',
  ).run(newKey, clampText(objectName, 200), String(eventType), String(oldKey));
}

/* ------------------------------------------------------------------ */
/* 派发与投递（S4-15 投递域：delivery/，队列/timing 单主状态）        */
/* ------------------------------------------------------------------ */

const NOTIFY_DELIVERY_DEPS = Object.freeze({
  BARK_LEVELS,
  NEW_CHANNEL_TYPES,
  NOTIFICATION_EVENTS,
  clampText,
  getChannelRow,
  isOfficialChannelHost,
  isSupportedType,
  listChannels,
  nowIso,
  parseConfig,
  parseEvents,
  readEventState,
  recordDelivery,
});

/**
 * 派发一个业务事件。同步返回，绝不等待网络、绝不向调用方抛错。
 * 返回 { matched, queued, deduped } 供调用方决定是否标记 24h 状态。
 */
export function dispatchEvent(payload = {}, options) {
  return dispatchEventWithDeps(NOTIFY_DELIVERY_DEPS, payload, options);
}

/** 等待队列清空（测试与优雅关闭使用）。 */
export async function waitForNotificationsIdle(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (hasPendingDeliveryWork() && Date.now() < deadline) {
    await sleep(10);
  }
  return !hasPendingDeliveryWork();
}

/** 三类渠道的请求构造；导出便于单元测试断言。 */
export function buildChannelRequest(channel, payload) {
  return buildChannelRequestWithDeps(NOTIFY_DELIVERY_DEPS, channel, payload);
}

/**
 * 发送一次通知。最多 5 次重定向，逐跳做 SSRF 校验；Webhook 跨源重定向
 * 丢弃自定义鉴权头；飞书/PushPlus/ntfy/Bark/Gotify 遇到跨源重定向直接失败，
 * 避免把 URL 或请求体中的 token 发到新 host；单次尝试 10s 超时；响应体最多读 64KB。
 */
export function deliverOnce(options) {
  return deliverOnceWithDeps(NOTIFY_DELIVERY_DEPS, options);
}

/* ------------------------------------------------------------------ */
/* 测试通知                                                            */
/* ------------------------------------------------------------------ */

export const TEST_NOTIFICATION_PAYLOAD = {
  eventType: 'test',
  objectName: '',
  title: '订阅控制台（Sub-Deck）· 测试通知',
  message: '这是一条来自订阅控制台（Sub-Deck）的测试通知。测试只尝试 1 次，最长 10 秒。',
};

function buildTestChannelFromInput(input, existingRow) {
  const existingConfig = existingRow ? parseConfig(existingRow) : null;
  const existing = existingRow
    ? {
        type: existingRow.type,
        name: existingRow.name,
        enabled: Boolean(existingRow.enabled),
        events: parseEvents(existingRow.events),
        allowPrivate: Boolean(existingRow.allow_private),
        config: existingConfig,
      }
    : null;
  const { errors, value } = normalizeChannelInput(input, existing);
  if (errors.length) throw new HttpError(400, errors[0], { errors });
  return {
    id: existingRow ? Number(existingRow.id) : null,
    name: value.name,
    type: value.type,
    allowPrivate: value.allowPrivate,
    config: value.config,
    unsaved: !existingRow,
  };
}

function testSuccessMessage(type) {
  return type === 'pushplus' ? '测试通知已提交至 PushPlus，请在微信中确认' : '测试通知已发送';
}

async function runTest(channel, { unsaved }) {
  const started = Date.now();
  const result = await deliverOnce({ channel, payload: TEST_NOTIFICATION_PAYLOAD });
  const channelName = unsaved ? `${channel.name}（未保存）` : channel.name;
  const deliveryId = recordDelivery({
    eventType: 'test',
    objectName: '',
    channelId: channel.id,
    channelName,
    result: result.ok ? 'success' : 'failed',
    reason: result.ok ? '' : result.message || errorReason(result.kind, { status: result.status }),
    attempts: 1,
    durationMs: Date.now() - started,
  });
  if (channel.id) {
    db.prepare('UPDATE notification_channels SET last_test_at = ? WHERE id = ?').run(
      nowIso(),
      channel.id,
    );
  }
  return {
    ok: result.ok,
    kind: result.kind,
    status: result.status,
    message: result.ok ? testSuccessMessage(channel.type) : `测试失败：${result.message}`,
    errorKind: result.kind,
    durationMs: Date.now() - started,
    deliveryId,
  };
}

/** 测试已保存渠道：绕过启停、事件订阅与去重，只尝试 1 次。 */
export async function testSavedChannel(id) {
  const row = getChannelRow(id);
  if (!row) throw new HttpError(404, '通知渠道不存在');
  if (!isSupportedType(row.type)) {
    throw new HttpError(400, '该通知渠道类型已下线，无法发送测试');
  }
  const config = parseConfig(row);
  if (!config) {
    const deliveryId = recordDelivery({
      eventType: 'test',
      objectName: '',
      channelId: row.id,
      channelName: row.name,
      result: 'failed',
      reason: ERROR_MESSAGES.secret_unavailable,
    });
    return {
      ok: false,
      kind: 'secret_unavailable',
      status: 0,
      message: `测试失败：${ERROR_MESSAGES.secret_unavailable}`,
      errorKind: 'secret_unavailable',
      durationMs: 0,
      deliveryId,
    };
  }
  return runTest(
    {
      id: Number(row.id),
      name: row.name,
      type: row.type,
      allowPrivate: Boolean(row.allow_private),
      config,
    },
    { unsaved: false },
  );
}

/** 测试草稿渠道：表单未保存时也可测试；编辑时留空的字段取已保存值。 */
export async function testDraftChannel(input = {}) {
  const id =
    input.id === undefined || input.id === null || input.id === '' ? null : Number(input.id);
  const existingRow = id ? getChannelRow(id) : null;
  if (id && !existingRow) throw new HttpError(404, '通知渠道不存在');
  const requestedType =
    input.type === undefined || input.type === null ? '' : String(input.type).trim();
  if (
    (requestedType && !isSupportedType(requestedType)) ||
    (!requestedType && existingRow && !isSupportedType(existingRow.type))
  ) {
    throw new HttpError(400, '该通知渠道类型已下线，无法发送测试');
  }
  const channel = buildTestChannelFromInput(input, existingRow);
  return runTest(channel, { unsaved: channel.unsaved });
}
