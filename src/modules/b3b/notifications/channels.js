/*
 * B3b notifications 渠道视图与输入归一化。
 * 复用 modules/notifications/normalize 的纯校验实现（不 import 旧 db/crypto）；
 * 常量与掩码逻辑在本文件内保持与 2.x publicChannel 同口径。
 */
import {
  BARK_DEFAULT_SERVER,
  NEW_CHANNEL_TYPES,
  NTFY_DEFAULT_SERVER,
  SIGNING_SECRET_MAX,
  SIGNING_SECRET_MIN,
  normalizeChannelFields,
} from './normalize/index.js';
import { BARK_LEVELS } from './normalize/readers.js';

export const NOTIFICATION_TYPES = Object.freeze([
  'feishu',
  'pushplus',
  'webhook',
  'ntfy',
  'bark',
  'gotify',
  'email',
]);
export const NOTIFICATION_EVENTS = Object.freeze([
  'source_sync_failed',
  'subscription_threshold',
  'book_source_check_failed',
  'ai_gateway_error_burst',
  'tvbox_check_failed',
  'mcp_check_failed',
  'mcp_tools_changed',
  'ai_budget_alert',
  'service_down',
  'service_recovered',
]);
export const NOTIFICATION_MAX_CHANNELS = 10;
export const DELIVERY_RETENTION_DAYS = 30;
export const LEGACY_TYPE_LABEL = '旧类型（已下线）';
export const TYPE_LABELS = Object.freeze({
  feishu: '飞书群机器人',
  pushplus: 'PushPlus',
  webhook: 'Webhook',
  ntfy: 'ntfy',
  bark: 'Bark',
  gotify: 'Gotify',
  email: '邮件（SMTP）',
});
export const EVENT_LABELS = Object.freeze({
  source_sync_failed: '来源同步失败',
  subscription_threshold: '订阅阈值',
  book_source_check_failed: '书源大面积失效',
  ai_gateway_error_burst: 'AI 网关批量报错',
  tvbox_check_failed: 'TVBox 体检失败',
  mcp_check_failed: 'MCP 巡检失败',
  mcp_tools_changed: 'MCP 工具变更',
  ai_budget_alert: 'AI 预算告警',
  service_down: '服务离线',
  service_recovered: '服务恢复',
  test: '测试',
});
export const RESERVED_WEBHOOK_HEADERS = Object.freeze([
  'x-subdeck-signature',
  'x-subdeck-timestamp',
]);
const OFFICIAL_NTFY = 'ntfy.sh';
const OFFICIAL_BARK = 'api.day.app';

const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g; // eslint-disable-line no-control-regex -- 审计/展示剥离控制字符

export function clampText(value, max = 200) {
  const text = String(value ?? '').trim();
  return text.length > max ? text.slice(0, max) : text;
}

/** 展示/审计统一去控制字符并限长。 */
export function safeText(value, max = 200) {
  return clampText(String(value ?? '').replace(CONTROL_PATTERN, ' '), max);
}

export function nowIso(clock = Date.now) {
  return new Date(clock()).toISOString();
}

function urlHostname(value) {
  try {
    return new URL(String(value || '')).hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return '';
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

export function isOfficialNotificationHost(value) {
  const host = urlHostname(value);
  return host === OFFICIAL_NTFY || host === OFFICIAL_BARK;
}

export function isOfficialChannelHost(type, value) {
  const host = urlHostname(value);
  if (type === 'ntfy') return host === OFFICIAL_NTFY;
  if (type === 'bark') return host === OFFICIAL_BARK;
  return false;
}

/** 只显示协议 + host，路径/query 与密钥一律 ****；邮件只显示服务器与端口。 */
export function maskChannelTarget(config) {
  if (config?.host) {
    const port = Number(config.port);
    return `${String(config.host)}${Number.isInteger(port) ? `:${port}` : ''}`;
  }
  const origin = urlOrigin(config?.url);
  return origin ? `${origin}/****` : '';
}

export function fixedTarget(type, config) {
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

export function hasSecret(type, config) {
  if (!config) return false;
  if (type === 'feishu') return Boolean(config.url);
  if (type === 'pushplus') return Boolean(config.token);
  if (type === 'webhook') return Boolean(config.headerValue);
  if (type === 'ntfy') return Boolean(config.token);
  if (type === 'bark') return Boolean(config.key);
  if (type === 'gotify') return Boolean(config.token);
  if (type === 'email') return Boolean(config.password);
  return false;
}

export function isSupportedType(type) {
  return NOTIFICATION_TYPES.includes(type);
}

export function parseEvents(value) {
  try {
    const list = JSON.parse(value || '[]');
    if (!Array.isArray(list)) return [];
    return list.filter((item) => NOTIFICATION_EVENTS.includes(item));
  } catch {
    return [];
  }
}

export function parseConfig(crypto, row) {
  if (!row?.config_encrypted) return null;
  const plain = crypto.decryptSecret(row.config_encrypted);
  if (!plain) return null;
  try {
    const parsed = JSON.parse(plain);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function channelMeta(type, config) {
  if (!config) return {};
  if (type === 'webhook') {
    return {
      headerName: safeText(config.headerName, 100),
      hasSigningSecret: Boolean(config.signingSecret),
      hasHeaderValue: Boolean(config.headerValue),
    };
  }
  if (type === 'ntfy') {
    const priority = Number(config.priority);
    return {
      priority: Number.isInteger(priority) && priority >= 1 && priority <= 5 ? priority : 3,
      tags: Array.isArray(config.tags)
        ? config.tags.slice(0, 10).map((tag) => safeText(tag, 32))
        : [],
    };
  }
  if (type === 'bark') {
    return {
      group: safeText(config.group, 64),
      sound: safeText(config.sound, 64),
      level: BARK_LEVELS.includes(config.level) ? config.level : 'active',
    };
  }
  if (type === 'gotify') {
    const priority = Number(config.priority);
    return {
      priority: Number.isInteger(priority) && priority >= 0 && priority <= 10 ? priority : 5,
    };
  }
  if (type === 'email') {
    const port = Number(config.port);
    return {
      host: safeText(config.host, 255),
      port: Number.isInteger(port) ? port : 25,
      secure: config.secure === true,
      allowInsecureAuth: config.allowInsecureAuth === true,
      username: safeText(config.username, 256),
      from: safeText(config.from, 254),
      to: Array.isArray(config.to) ? config.to.slice(0, 10).map((item) => safeText(item, 254)) : [],
    };
  }
  return {};
}

/** 渠道公开投影白名单；绝不返回 config/密文/secret。 */
export function publicChannel(crypto, row) {
  if (!row) return null;
  const config = parseConfig(crypto, row);
  const legacy = !isSupportedType(row.type);
  return {
    id: Number(row.id),
    name: row.name,
    type: row.type,
    typeLabel: legacy ? LEGACY_TYPE_LABEL : TYPE_LABELS[row.type] || row.type,
    legacy,
    sendable: !legacy && Boolean(config),
    enabled: legacy ? false : Boolean(row.enabled),
    events: parseEvents(row.events),
    configAvailable: Boolean(config),
    maskedTarget: config ? fixedTarget(row.type, config) || maskChannelTarget(config) : '',
    hasSecret: !legacy && hasSecret(row.type, config),
    meta: channelMeta(row.type, config),
    lastTestAt: row.last_test_at || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const NORMALIZE_DEPS = Object.freeze({
  NOTIFICATION_EVENTS,
  clampText,
  isOfficialChannelHost,
  isSupportedType,
  reservedWebhookHeaders: RESERVED_WEBHOOK_HEADERS,
});

/** 归一化输入：existing 为 { type,name,enabled,events,config }。 */
export function normalizeChannelInput(input, existing = null) {
  return normalizeChannelFields(input, existing, NORMALIZE_DEPS);
}

/** 审计专用状态：只含布尔/掩码，无任何 secret 原文。 */
export function channelAuditState(crypto, row) {
  if (!row) return null;
  const config = parseConfig(crypto, row);
  return {
    id: Number(row.id),
    name: safeText(row.name, 100),
    type: safeText(row.type, 32),
    enabled: Boolean(row.enabled),
    events: parseEvents(row.events),
    configAvailable: Boolean(config),
    targetMask: config ? fixedTarget(row.type, config) || maskChannelTarget(config) : '',
    hasSecret: isSupportedType(row.type) && hasSecret(row.type, config),
  };
}

export {
  BARK_DEFAULT_SERVER,
  NEW_CHANNEL_TYPES,
  NTFY_DEFAULT_SERVER,
  SIGNING_SECRET_MAX,
  SIGNING_SECRET_MIN,
  BARK_LEVELS,
};
