import { createHmac } from 'node:crypto';
import { db } from './db.js';
import { HttpError } from './errors.js';
import { encryptSecret, decryptSecret } from './crypto.js';
import { readNotificationDedupeMinutes } from './settings.js';
import { assertSafeUrl } from './tvbox.js';
import { clearNotificationEventState } from './modules/notifications/event-state.js';
import { createLogger } from './infra/logger.js';
export { clearNotificationEventState } from './modules/notifications/event-state.js';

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
export const PUSHPLUS_ENDPOINT = 'https://www.pushplus.plus/send';
export const NTFY_DEFAULT_SERVER = 'https://ntfy.sh';
export const BARK_DEFAULT_SERVER = 'https://api.day.app';
const NTFY_OFFICIAL_HOST = 'ntfy.sh';
const BARK_OFFICIAL_HOST = 'api.day.app';
const BARK_LEVELS = ['active', 'timeSensitive', 'passive'];
const NEW_CHANNEL_TYPES = new Set(['ntfy', 'bark', 'gotify']);

const QUEUE_LIMIT = 200;
const REDIRECT_LIMIT = 5;
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_TITLE_LENGTH = 200;
const MAX_MESSAGE_LENGTH = 1000;
const DEFAULT_TIMEOUT_MS = 10 * 1000;
const DELIVERY_RETENTION_DAYS = 30;

/* 固定签名头名称：不允许用户在自定义鉴权头中复用（大小写不敏感）。 */
export const SIGNATURE_HEADER = 'X-SubDeck-Signature';
export const TIMESTAMP_HEADER = 'X-SubDeck-Timestamp';
export const SIGNING_SECRET_MIN = 16;
export const SIGNING_SECRET_MAX = 256;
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

// 单元测试可以压缩重试间隔；生产固定 1s / 4s。
let timing = { timeoutMs: DEFAULT_TIMEOUT_MS, retryDelaysMs: [1000, 4000] };

export function setNotificationTimingForTest(next = {}) {
  timing = {
    timeoutMs: Number.isFinite(next.timeoutMs) ? next.timeoutMs : timing.timeoutMs,
    retryDelaysMs: Array.isArray(next.retryDelaysMs)
      ? next.retryDelaysMs.map((value) => Math.max(0, Number(value) || 0))
      : timing.retryDelaysMs,
  };
}

export function resetNotificationTimingForTest() {
  timing = { timeoutMs: DEFAULT_TIMEOUT_MS, retryDelaysMs: [1000, 4000] };
}

/* ------------------------------------------------------------------ */
/* 数据库与序列化                                                      */
/* ------------------------------------------------------------------ */

const queue = [];
const pendingKeys = new Set();
let workerRunning = false;

function nowIso() {
  return new Date().toISOString();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
    maskedTarget: config
      ? fixedTarget(row.type, config) || maskChannelTarget(config)
      : '',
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
  const rows = db
    .prepare('SELECT * FROM notification_channels ORDER BY id ASC')
    .all();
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
  const headerName =
    config && type === 'webhook' ? String(config.headerName || '').trim() : '';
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
    tokenRaw:
      config && type === 'pushplus' && typeof config.token === 'string' ? config.token : '',
    signingSecretRaw:
      config && type === 'webhook' && typeof config.signingSecret === 'string'
        ? config.signingSecret
        : '',
    // 仅用于审计比较的秘密原文，绝不序列化到接口/日志。
    ntfyTokenRaw:
      config && type === 'ntfy' && typeof config.token === 'string' ? config.token : '',
    barkKeyRaw:
      config && type === 'bark' && typeof config.key === 'string' ? config.key : '',
    gotifyTokenRaw:
      config && type === 'gotify' && typeof config.token === 'string' ? config.token : '',
  };
}

/* ------------------------------------------------------------------ */
/* 渠道校验                                                            */
/* ------------------------------------------------------------------ */

function readHttpUrl(raw, { required = true, defaultValue = '', forbidQuery = false } = {}) {
  let text = String(raw ?? '').trim();
  if (!text) text = defaultValue;
  if (!text) {
    if (required) return { error: '服务器地址不能为空' };
    return { value: '' };
  }
  if (text.length > 2048) return { error: '服务器地址不能超过 2048 个字符' };
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return { error: '服务器地址不是合法的 URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { error: '服务器地址只支持 http/https' };
  }
  if (parsed.username || parsed.password) {
    return { error: '服务器地址不能包含账号密码' };
  }
  if (!parsed.hostname) return { error: '服务器地址缺少域名' };
  if (forbidQuery && (parsed.search || parsed.hash)) {
    return { error: '服务器地址不能包含查询参数或片段' };
  }
  return { value: text.replace(/\/+$/, '') };
}

function readSecretValue(input, key, existingValue, {
  clear = false,
  label,
  min = 1,
  max = 512,
} = {}) {
  const raw = input[key];
  if (typeof raw === 'string' && raw.trim()) {
    const value = raw.trim();
    if (value.length < min || value.length > max) {
      return { error: `${label}长度需为 ${min}–${max} 个字符` };
    }
    if (/\s/.test(value) || /[\u0000-\u001f\u007f]/.test(value)) { // eslint-disable-line no-control-regex -- 有意拒绝 C0 控制字符和 DEL
      return { error: `${label}不能包含空白或控制字符` };
    }
    return { value };
  }
  if (clear) return { value: '' };
  return { value: existingValue || '' };
}

function readChannelPriority(input, existingValue, { min, max, defaultValue, label }) {
  const raw = input.priority;
  const blank = raw === undefined || raw === null || String(raw).trim() === '';
  if (blank) {
    const existing = Number(existingValue);
    if (
      existingValue !== undefined &&
      existingValue !== null &&
      existingValue !== '' &&
      Number.isInteger(existing) &&
      existing >= min &&
      existing <= max
    ) {
      return { value: existing };
    }
    return { value: defaultValue };
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    return { error: `${label}需为 ${min}–${max} 的整数` };
  }
  return { value };
}

function readNtfyTopic(input, existingValue) {
  const raw = input.topic;
  if (typeof raw === 'string' && raw.trim()) {
    const topic = raw.trim();
    if (topic.length < 1 || topic.length > 64) {
      return { error: 'ntfy topic 长度需为 1–64 个字符' };
    }
    if (!/^[A-Za-z0-9_-]+$/.test(topic)) {
      return { error: 'ntfy topic 只能包含字母、数字、下划线和短横线' };
    }
    return { value: topic };
  }
  if (typeof existingValue === 'string' && existingValue) {
    return { value: existingValue };
  }
  return { error: 'ntfy topic 不能为空' };
}

function readNtfyTags(input, existingValue) {
  let rawList;
  if (input.tags === undefined) {
    rawList = Array.isArray(existingValue) ? existingValue : [];
  } else if (Array.isArray(input.tags)) {
    rawList = input.tags;
  } else if (typeof input.tags === 'string') {
    rawList = input.tags.split(/[,，]/);
  } else {
    return { error: 'ntfy tags 必须是数组' };
  }
  const tags = [];
  for (const raw of rawList) {
    if (raw === undefined || raw === null) continue;
    const tag = String(raw).trim();
    if (!tag) continue;
    if (tag.length < 1 || tag.length > 32) {
      return { error: 'ntfy 单个 tag 长度需为 1–32 个字符' };
    }
    if (/[\u0000-\u001f\u007f]/.test(tag)) { // eslint-disable-line no-control-regex -- 有意拒绝 tag 中的 C0 控制字符和 DEL
      return { error: 'ntfy tags 不能包含控制字符' };
    }
    tags.push(tag);
  }
  if (tags.length > 10) return { error: 'ntfy tags 最多 10 个' };
  return { value: tags };
}

function readBarkLevel(input, existingValue) {
  const raw = input.level === undefined ? existingValue : input.level;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { value: 'active' };
  }
  const level = String(raw).trim();
  if (!BARK_LEVELS.includes(level)) {
    return { error: 'Bark level 只能是 active、timeSensitive 或 passive' };
  }
  return { value: level };
}

function readOptionalText(input, key, existingValue, max, label) {
  const raw = input[key] === undefined ? existingValue : input[key];
  if (raw === undefined || raw === null) return { value: '' };
  const text = String(raw).trim();
  if (text.length > max) return { error: `${label}不能超过 ${max} 个字符` };
  return { value: text };
}

function readOptionalSecret(input, key, existingValue, { clear = false } = {}) {
  const raw = input[key];
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (clear) return '';
  return existingValue || '';
}

function readFeishuUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { error: '飞书 Webhook 地址不能为空' };
  if (text.length > 2048) return { error: '飞书 Webhook 地址不能超过 2048 个字符' };
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return { error: '请输入合法的飞书群机器人 Webhook 地址' };
  }
  if (parsed.protocol !== 'https:') return { error: '飞书 Webhook 地址必须使用 https' };
  if (parsed.username || parsed.password) {
    return { error: '飞书 Webhook 地址不能包含账号密码' };
  }
  if (parsed.search || parsed.hash) {
    return { error: '飞书 Webhook 地址不能包含查询参数或片段' };
  }
  if (parsed.port) return { error: '飞书 Webhook 地址不能包含端口' };
  if (parsed.hostname !== 'open.feishu.cn') {
    return { error: '飞书 Webhook 地址必须为 open.feishu.cn 官方域名' };
  }
  if (!parsed.pathname.startsWith('/open-apis/bot/v2/hook/')) {
    return { error: '飞书 Webhook 地址路径必须为 /open-apis/bot/v2/hook/<token>' };
  }
  const token = parsed.pathname.slice('/open-apis/bot/v2/hook/'.length);
  if (!token || token.includes('/') || /\s/.test(token)) {
    return { error: '飞书 Webhook 地址缺少有效的 token' };
  }
  return { value: text };
}

function readPushplusToken(input, existingValue, { clear = false } = {}) {
  const raw = input.token;
  if (typeof raw === 'string' && raw.trim()) {
    const token = raw.trim();
    if (token.length < 8 || token.length > 256) {
      return { error: 'PushPlus Token 长度需为 8–256 个字符' };
    }
    if (/\s/.test(token) || /[\u0000-\u001f\u007f]/.test(token)) { // eslint-disable-line no-control-regex -- 有意拒绝 C0 控制字符和 DEL
      return { error: 'PushPlus Token 不能包含空白或控制字符' };
    }
    return { value: token };
  }
  if (clear) return { value: '' };
  return { value: existingValue || '' };
}

/**
 * 校验并归一化渠道输入。existing 为解密后的旧配置；类型切换时不继承旧字段。
 * 返回 { errors, value }，value 是可直接加密保存的配置对象。
 */
export function normalizeChannelInput(input = {}, existing = null) {
  const errors = [];
  const existingType = existing?.type || '';
  // 旧类型没有可沿用的类型：未显式传 type 时不能把旧 key 当作新类型，
  // 必须让用户明确选择，转换流程才不会误报「类型已下线」。
  const fallbackType =
    existing && isSupportedType(existingType) ? existingType : '';
  const type = String(input.type === undefined ? fallbackType : input.type ?? '').trim();
  if (!type) {
    errors.push(existing && !isSupportedType(existing.type) ? '请选择新的渠道类型' : '请选择通知渠道类型');
    return { errors, value: null };
  }
  if (!isSupportedType(type)) {
    errors.push('该通知渠道类型已下线');
    return { errors, value: null };
  }
  const sameType = type === existingType;
  const oldConfig = sameType ? existing?.config || null : null;
  const unavailable = sameType && existing && !existing.config;
  const converting = Boolean(existing && !isSupportedType(existing.type));

  const name = clampText(input.name !== undefined ? input.name : existing?.name, 64);
  if (!name) errors.push('渠道名称不能为空');

  let events;
  if (input.events === undefined) {
    events = existing?.events || [...NOTIFICATION_EVENTS];
  } else if (Array.isArray(input.events)) {
    events = input.events
      .map(String)
      .filter((item) => NOTIFICATION_EVENTS.includes(item));
  } else {
    errors.push('事件订阅必须是数组');
    events = [];
  }

  // 飞书/PushPlus 使用固定官方地址，不接受也不保存「允许内网」；
  // Webhook 与 ntfy/Bark/Gotify 逐渠道显式放行，官方 host 仍强制阻断。
  let allowPrivate =
    type === 'webhook' || NEW_CHANNEL_TYPES.has(type)
      ? input.allowPrivate === undefined
        ? Boolean(existing?.allowPrivate)
        : Boolean(input.allowPrivate)
      : false;
  // 旧类型转换后默认停用，必须由用户显式启用。
  const enabled = converting
    ? false
    : input.enabled === undefined
      ? existing?.enabled !== false
      : Boolean(input.enabled);

  const config = { type };
  if (type === 'feishu') {
    const urlBlank = input.url === undefined || String(input.url).trim() === '';
    const candidate = urlBlank ? (input.clearUrl ? '' : oldConfig?.url || '') : input.url;
    const result = readFeishuUrl(candidate);
    if (result.error) errors.push(result.error);
    else config.url = result.value;
  } else if (type === 'pushplus') {
    const result = readPushplusToken(input, oldConfig?.token, {
      clear: Boolean(input.clearToken),
    });
    if (result.error) errors.push(result.error);
    else if (!result.value) errors.push('PushPlus Token 不能为空');
    else config.token = result.value;
  } else if (type === 'webhook') {
    const urlInput = input.url;
    const urlBlank = urlInput === undefined || String(urlInput).trim() === '';
    const urlResult = readHttpUrl(urlBlank ? oldConfig?.url || '' : urlInput, {
      required: true,
    });
    if (urlResult.error) errors.push(urlResult.error);
    config.url = urlResult.value ? urlResult.value.replace(/\/+$/, '') : '';

    const headerName = clampText(
      input.headerName !== undefined ? input.headerName : oldConfig?.headerName,
      100
    );
    if (headerName && !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(headerName)) {
      errors.push('鉴权头名称包含非法字符');
    }
    if (headerName && RESERVED_WEBHOOK_HEADERS.includes(headerName.toLowerCase())) {
      errors.push(
        '鉴权头名称不能使用保留头 X-SubDeck-Signature 或 X-SubDeck-Timestamp（不区分大小写）'
      );
    }
    config.headerName = headerName;
    config.headerValue = readOptionalSecret(input, 'headerValue', oldConfig?.headerValue, {
      clear: Boolean(input.clearHeaderValue),
    });

    // 签名密钥：留空保持原值；clearSigningSecret 显式清除；只对 webhook 生效。
    const signingRaw =
      typeof input.signingSecret === 'string' ? input.signingSecret.trim() : '';
    let signingSecret = oldConfig?.signingSecret || '';
    if (signingRaw) {
      if (signingRaw.length < SIGNING_SECRET_MIN || signingRaw.length > SIGNING_SECRET_MAX) {
        errors.push(`签名密钥需为 ${SIGNING_SECRET_MIN}–${SIGNING_SECRET_MAX} 个字符`);
      } else {
        signingSecret = signingRaw;
      }
    } else if (input.clearSigningSecret) {
      signingSecret = '';
    }
    if (signingSecret) config.signingSecret = signingSecret;
  } else if (type === 'ntfy') {
    const urlBlank = input.url === undefined || String(input.url).trim() === '';
    const urlResult = readHttpUrl(urlBlank ? oldConfig?.url || '' : input.url, {
      required: false,
      defaultValue: NTFY_DEFAULT_SERVER,
      forbidQuery: true,
    });
    if (urlResult.error) errors.push(urlResult.error);
    else config.url = urlResult.value;

    const topicResult = readNtfyTopic(input, oldConfig?.topic);
    if (topicResult.error) errors.push(topicResult.error);
    else config.topic = topicResult.value;

    const tokenResult = readSecretValue(input, 'token', oldConfig?.token, {
      clear: Boolean(input.clearToken),
      label: 'ntfy Token',
    });
    if (tokenResult.error) errors.push(tokenResult.error);
    else if (tokenResult.value) config.token = tokenResult.value;

    const priorityResult = readChannelPriority(input, oldConfig?.priority, {
      min: 1,
      max: 5,
      defaultValue: 3,
      label: 'ntfy 优先级',
    });
    if (priorityResult.error) errors.push(priorityResult.error);
    else config.priority = priorityResult.value;

    const tagsResult = readNtfyTags(input, oldConfig?.tags);
    if (tagsResult.error) errors.push(tagsResult.error);
    else config.tags = tagsResult.value;
  } else if (type === 'bark') {
    const urlBlank = input.url === undefined || String(input.url).trim() === '';
    const urlResult = readHttpUrl(urlBlank ? oldConfig?.url || '' : input.url, {
      required: false,
      defaultValue: BARK_DEFAULT_SERVER,
      forbidQuery: true,
    });
    if (urlResult.error) errors.push(urlResult.error);
    else config.url = urlResult.value;

    const keyResult = readSecretValue(input, 'key', oldConfig?.key, {
      clear: Boolean(input.clearKey),
      label: 'Bark device key',
      min: 1,
      max: 256,
    });
    if (keyResult.error) errors.push(keyResult.error);
    else if (!keyResult.value) errors.push('Bark device key 不能为空');
    else config.key = keyResult.value;

    const groupResult = readOptionalText(input, 'group', oldConfig?.group, 64, 'Bark group');
    if (groupResult.error) errors.push(groupResult.error);
    else if (groupResult.value) config.group = groupResult.value;

    const soundResult = readOptionalText(input, 'sound', oldConfig?.sound, 64, 'Bark sound');
    if (soundResult.error) errors.push(soundResult.error);
    else if (soundResult.value) config.sound = soundResult.value;

    const levelResult = readBarkLevel(input, oldConfig?.level);
    if (levelResult.error) errors.push(levelResult.error);
    else config.level = levelResult.value;
  } else if (type === 'gotify') {
    const urlBlank = input.url === undefined || String(input.url).trim() === '';
    const urlResult = readHttpUrl(urlBlank ? oldConfig?.url || '' : input.url, {
      required: true,
      forbidQuery: true,
    });
    if (urlResult.error) errors.push(urlResult.error);
    else config.url = urlResult.value;

    const tokenResult = readSecretValue(input, 'token', oldConfig?.token, {
      clear: Boolean(input.clearToken),
      label: 'Gotify app token',
    });
    if (tokenResult.error) errors.push(tokenResult.error);
    else if (!tokenResult.value) errors.push('Gotify app token 不能为空');
    else config.token = tokenResult.value;

    const priorityResult = readChannelPriority(input, oldConfig?.priority, {
      min: 0,
      max: 10,
      defaultValue: 5,
      label: 'Gotify 优先级',
    });
    if (priorityResult.error) errors.push(priorityResult.error);
    else config.priority = priorityResult.value;
  }

  // 官方 ntfy.sh / api.day.app 不允许访问内网，即使请求里显式开启。
  if (isOfficialChannelHost(type, config.url)) allowPrivate = false;

  if (
    unavailable &&
    !config.url &&
    !config.token &&
    !config.headerValue &&
    !config.key
  ) {
    errors.push('已保存的配置不可用，请重新填写');
  }
  return { errors, value: { name, type, enabled, events, allowPrivate, config } };
}

function assertUniqueName(name, excludeId = null) {
  const row = db
    .prepare('SELECT id FROM notification_channels WHERE name = ?')
    .get(name);
  if (row && Number(row.id) !== Number(excludeId)) {
    throw new HttpError(409, '渠道名称已存在');
  }
}

function assertChannelLimit() {
  const { count } = db
    .prepare('SELECT COUNT(*) AS count FROM notification_channels')
    .get();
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
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      value.name,
      value.type,
      value.enabled ? 1 : 0,
      JSON.stringify(value.events),
      value.allowPrivate ? 1 : 0,
      encryptSecret(JSON.stringify(value.config)),
      now,
      now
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
      WHERE id = ?`
  ).run(
    value.name,
    value.type,
    value.enabled ? 1 : 0,
    JSON.stringify(value.events),
    value.allowPrivate ? 1 : 0,
    encryptSecret(JSON.stringify(value.config)),
    nowIso(),
    Number(row.id)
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
    Number(row.id)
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

const ERROR_MESSAGES = {
  timeout: '连接超时',
  dns: 'DNS 解析失败',
  tls: 'TLS 握手失败',
  connect: '连接失败',
  redirects: '重定向过多',
  too_large: '响应过大',
  blocked_private: '已被安全策略阻止（内网/本机）',
  invalid_url: '地址无效',
  invalid_response: '响应格式错误',
  secret_unavailable: '配置不可用，请重新填写',
  duplicate: '10 分钟内重复',
  queue_full: '队列已满',
  disabled: '渠道已停用',
  not_subscribed: '未订阅该事件',
  deleted: '渠道已删除',
};

export function errorReason(kind, { status = 0 } = {}) {
  if (kind === 'http_4xx' || kind === 'http_5xx') {
    return status ? `HTTP ${status}` : 'HTTP 错误';
  }
  return ERROR_MESSAGES[kind] || '发送失败';
}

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
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
      Number(durationMs) || 0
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
      WHERE id NOT IN (SELECT id FROM notification_deliveries ORDER BY id DESC LIMIT 200)`
  ).run();
}

export function listDeliveries({ limit = 100 } = {}) {
  const max = Math.min(Math.max(Number(limit) || 100, 1), 100);
  const cutoff = new Date(Date.now() - DELIVERY_RETENTION_DAYS * 86400_000).toISOString();
  const rows = db
    .prepare(
      `SELECT * FROM notification_deliveries
        WHERE created_at >= ?
        ORDER BY id DESC LIMIT ?`
    )
    .all(cutoff, max);
  const { count } = db
    .prepare(
      'SELECT COUNT(*) AS count FROM notification_deliveries WHERE created_at >= ?'
    )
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
      .prepare(
        'SELECT * FROM notification_event_state WHERE event_type = ? AND event_key = ?'
      )
      .get(eventType, eventKey) || null
  );
}

function markEventDispatched(eventType, eventKey, objectName) {
  db.prepare(
    `INSERT INTO notification_event_state
      (event_type, event_key, object_name, last_dispatched_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(event_type, event_key) DO UPDATE SET
       object_name = excluded.object_name,
       last_dispatched_at = excluded.last_dispatched_at`
  ).run(eventType, eventKey, clampText(objectName, 200), nowIso());
}

/** 删除订阅时清理尚未发送的提醒任务（已入队但还没轮到的）。 */
export function cancelPendingNotifications(eventType, objectName) {
  const type = String(eventType);
  const object = String(objectName || '');
  for (let index = queue.length - 1; index >= 0; index -= 1) {
    const job = queue[index];
    if (job.payload.eventType === type && job.payload.objectName === object) {
      pendingKeys.delete(`${type}|${object}|${job.channelId}`);
      queue.splice(index, 1);
    }
  }
}

export function renameNotificationEventState(eventType, oldKey, newKey, objectName) {
  if (!oldKey || !newKey || oldKey === newKey) return;
  const row = readEventState(eventType, oldKey);
  if (!row) return;
  clearNotificationEventState(eventType, newKey);
  db.prepare(
    'UPDATE notification_event_state SET event_key = ?, object_name = ? WHERE event_type = ? AND event_key = ?'
  ).run(newKey, clampText(objectName, 200), String(eventType), String(oldKey));
}

function recentDeliveryExists({ channelId, eventType, objectName, windowMs }) {
  const cutoff = new Date(Date.now() - windowMs).toISOString();
  const row = db
    .prepare(
      `SELECT id FROM notification_deliveries
        WHERE channel_id = ? AND event_type = ? AND object_name = ?
          AND created_at >= ? AND result <> 'skipped'
        LIMIT 1`
    )
    .get(Number(channelId), String(eventType), clampText(objectName, 200), cutoff);
  return Boolean(row);
}

/**
 * 派发一个业务事件。同步返回，绝不等待网络、绝不向调用方抛错。
 * 返回 { matched, queued, deduped } 供调用方决定是否标记 24h 状态。
 */
export function dispatchEvent({
  eventType,
  eventKey,
  objectName,
  title,
  message,
  minIntervalMinutes = 24 * 60,
} = {}, { logger = notifyLogger } = {}) {
  const type = String(eventType || '');
  const key = String(eventKey || '');
  if (!NOTIFICATION_EVENTS.includes(type) || !key) {
    return { matched: 0, queued: 0, deduped: false };
  }
  try {
    if (minIntervalMinutes > 0) {
      const state = readEventState(type, key);
      if (state) {
        const last = Date.parse(state.last_dispatched_at) || 0;
        if (Date.now() - last < minIntervalMinutes * 60_000) {
          return { matched: 0, queued: 0, deduped: true };
        }
      }
    }

    const dedupeWindowMs = readNotificationDedupeMinutes() * 60_000;
    const channels = listChannels().filter(
      (channel) => channel.enabled && channel.events.includes(type)
    );
    let queued = 0;
    for (const channel of channels) {
      const payload = {
        eventType: type,
        objectName: clampText(objectName, 200),
        title: clampText(title, MAX_TITLE_LENGTH),
        message: clampText(message, MAX_MESSAGE_LENGTH),
      };
      const pendingKey = `${type}|${payload.objectName}|${channel.id}`;
      if (pendingKeys.has(pendingKey)) {
        recordDelivery({
          eventType: type,
          objectName: payload.objectName,
          channelId: channel.id,
          channelName: channel.name,
          result: 'skipped',
          reason: ERROR_MESSAGES.duplicate,
        });
        continue;
      }
      if (
        recentDeliveryExists({
          channelId: channel.id,
          eventType: type,
          objectName: payload.objectName,
          windowMs: dedupeWindowMs,
        })
      ) {
        recordDelivery({
          eventType: type,
          objectName: payload.objectName,
          channelId: channel.id,
          channelName: channel.name,
          result: 'skipped',
          reason: ERROR_MESSAGES.duplicate,
        });
        continue;
      }
      pendingKeys.add(pendingKey);
      const accepted = enqueueDelivery({ channelId: channel.id, channelName: channel.name, payload, logger });
      if (!accepted) pendingKeys.delete(pendingKey);
      else queued += 1;
    }
    if (queued > 0) markEventDispatched(type, key, objectName);
    return { matched: channels.length, queued, deduped: false };
  } catch (err) {
    scoped(logger).warn('事件入队失败', { eventType: type, error: errText(err) });
    return { matched: 0, queued: 0, deduped: false };
  }
}

/* ------------------------------------------------------------------ */
/* 有界队列与发送                                                      */
/* ------------------------------------------------------------------ */
const scoped = (logger) => logger.child({ module: 'notify' }); const notifyLogger = scoped(createLogger()); // 只记事件类型/渠道 id/去 URL 的错误信息，不记 webhook 地址与正文
const errText = (err) => String(err?.message ?? err).replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url]').slice(0, 200);

function enqueueDelivery(job) {
  if (queue.length >= QUEUE_LIMIT) {
    recordDelivery({
      eventType: job.payload.eventType,
      objectName: job.payload.objectName,
      channelId: job.channelId,
      channelName: job.channelName,
      result: 'skipped',
      reason: ERROR_MESSAGES.queue_full,
    });
    return false;
  }
  queue.push(job);
  kickWorker();
  return true;
}

function kickWorker() {
  if (workerRunning) return;
  workerRunning = true;
  Promise.resolve()
    .then(drainQueue)
    .catch((err) => notifyLogger.warn('队列处理失败', { error: errText(err) }))
    .finally(() => {
      workerRunning = false;
      if (queue.length) kickWorker();
    });
}

async function drainQueue() {
  while (queue.length) {
    const job = queue.shift();
    const pendingKey = `${job.payload.eventType}|${job.payload.objectName}|${job.channelId}`;
    try {
      await deliverEventJob(job);
    } catch (err) {
      // deliverEventJob 内部已经记录；这里只兜底，绝不影响主流程。
      scoped(job.logger || notifyLogger).warn('发送任务异常', { eventType: job.payload.eventType, channelId: job.channelId, error: errText(err) });
    } finally {
      pendingKeys.delete(pendingKey);
    }
  }
}

/** 等待队列清空（测试与优雅关闭使用）。 */
export async function waitForNotificationsIdle(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while ((workerRunning || queue.length) && Date.now() < deadline) {
    await sleep(10);
  }
  return !workerRunning && queue.length === 0;
}

async function deliverEventJob(job) {
  const row = getChannelRow(job.channelId);
  if (!row) {
    recordDelivery({
      ...job.payload,
      eventType: job.payload.eventType,
      objectName: job.payload.objectName,
      channelId: job.channelId,
      channelName: job.channelName,
      result: 'skipped',
      reason: ERROR_MESSAGES.deleted,
    });
    return;
  }
  // 防御性兜底：旧类型绝不发送，也不写新记录（避免降级行产生噪声）。
  if (!isSupportedType(row.type)) return;
  if (!row.enabled) {
    recordDelivery({
      eventType: job.payload.eventType,
      objectName: job.payload.objectName,
      channelId: row.id,
      channelName: row.name,
      result: 'skipped',
      reason: ERROR_MESSAGES.disabled,
    });
    return;
  }
  if (!parseEvents(row.events).includes(job.payload.eventType)) {
    recordDelivery({
      eventType: job.payload.eventType,
      objectName: job.payload.objectName,
      channelId: row.id,
      channelName: row.name,
      result: 'skipped',
      reason: ERROR_MESSAGES.not_subscribed,
    });
    return;
  }
  const config = parseConfig(row);
  if (!config) {
    recordDelivery({
      eventType: job.payload.eventType,
      objectName: job.payload.objectName,
      channelId: row.id,
      channelName: row.name,
      result: 'failed',
      reason: ERROR_MESSAGES.secret_unavailable,
    });
    return;
  }
  await deliverWithRetry({
    channel: {
      id: Number(row.id),
      name: row.name,
      type: row.type,
      allowPrivate: Boolean(row.allow_private),
      config,
    },
    payload: job.payload,
  });
}

function isRetryable(result) {
  if (result?.retryable === true) return true;
  if (result?.retryable === false) return false;
  if (result?.kind === 'http_4xx') return result.status === 408 || result.status === 429;
  return ['timeout', 'connect', 'dns', 'tls', 'http_5xx'].includes(result?.kind);
}

async function deliverWithRetry({ channel, payload }) {
  const started = Date.now();
  const attemptsLimit = 1 + timing.retryDelaysMs.length;
  let last = { ok: false, kind: 'connect', status: 0, message: ERROR_MESSAGES.connect };
  let attempts = 0;
  for (let index = 0; index < attemptsLimit; index += 1) {
    attempts += 1;
    try {
      last = await deliverOnce({ channel, payload });
    } catch (err) {
      // 响应流中断等未归类异常也必须写入发送记录，不能静默丢失。
      const kind = classifyFetchError(err);
      last = { ok: false, kind, status: 0, message: errorReason(kind) };
    }
    if (last.ok) break;
    if (!isRetryable(last)) break;
    if (index < timing.retryDelaysMs.length) {
      await sleep(timing.retryDelaysMs[index]);
    }
  }
  recordDelivery({
    eventType: payload.eventType,
    objectName: payload.objectName,
    channelId: channel.id,
    channelName: channel.name,
    result: last.ok ? 'success' : 'failed',
    reason: last.ok ? '' : last.message || errorReason(last.kind, { status: last.status }),
    attempts,
    durationMs: Date.now() - started,
  });
  return last;
}

/* ------------------------------------------------------------------ */
/* 渠道请求构造与发送                                                  */
/* ------------------------------------------------------------------ */

/** 三类渠道的请求构造；导出便于单元测试断言。 */
export function buildChannelRequest(channel, payload) {
  const config = channel.config || {};
  const newType = NEW_CHANNEL_TYPES.has(channel.type);
  const title = clampText(payload.title, newType ? 100 : MAX_TITLE_LENGTH);
  const message = clampText(payload.message, MAX_MESSAGE_LENGTH);
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json',
    'user-agent': 'Sub-Deck-Notify/1.22.0',
  };
  const authHeaders = [];
  const signatureHeaders = [];
  let url = '';
  let body = {};

  if (channel.type === 'feishu') {
    url = String(config.url || '');
    const lines = ['订阅控制台（Sub-Deck）'];
    if (title) lines.push(title);
    if (message) lines.push(message);
    body = { msg_type: 'text', content: { text: lines.join('\n') } };
  } else if (channel.type === 'pushplus') {
    url = PUSHPLUS_ENDPOINT;
    const pushTitle = clampText(title, 100);
    const lines = [];
    if (message) lines.push(message);
    if (payload.objectName) lines.push(`对象：${payload.objectName}`);
    const content = clampText(lines.join('\n'), MAX_MESSAGE_LENGTH) || pushTitle;
    body = {
      token: String(config.token || ''),
      title: pushTitle,
      content,
      template: 'txt',
    };
  } else if (channel.type === 'webhook') {
    url = String(config.url || '');
    body = {
      event: payload.eventType,
      object: payload.objectName,
      title,
      message,
      timestamp: new Date().toISOString(),
    };
    if (config.headerName && config.headerValue) {
      headers[config.headerName] = config.headerValue;
      authHeaders.push(config.headerName);
    }
  } else if (channel.type === 'ntfy') {
    const server = String(config.url || '').replace(/\/+$/, '');
    const topic = String(config.topic || '');
    if (server && topic) {
      url = `${server}/${encodeURIComponent(topic)}`;
      const priority = Number(config.priority);
      body = {
        title,
        message,
        priority: Number.isInteger(priority) && priority >= 1 && priority <= 5 ? priority : 3,
        tags: Array.isArray(config.tags) ? config.tags.map((tag) => String(tag)) : [],
      };
      if (config.token) {
        headers.Authorization = `Bearer ${String(config.token)}`;
        authHeaders.push('Authorization');
      }
    }
  } else if (channel.type === 'bark') {
    const server = String(config.url || '').replace(/\/+$/, '');
    const key = String(config.key || '');
    if (server && key) {
      url = `${server}/${encodeURIComponent(key)}`;
      body = {
        title,
        body: message,
        group: String(config.group || ''),
        sound: String(config.sound || ''),
        level: BARK_LEVELS.includes(config.level) ? config.level : 'active',
      };
    }
  } else if (channel.type === 'gotify') {
    const server = String(config.url || '').replace(/\/+$/, '');
    const token = String(config.token || '');
    if (server && token) {
      url = `${server}/message?token=${encodeURIComponent(token)}`;
      const priority = Number(config.priority);
      body = {
        title,
        message,
        priority: Number.isInteger(priority) && priority >= 0 && priority <= 10 ? priority : 5,
      };
    }
  }

  const rawBody = JSON.stringify(body);
  // 签名只对通用 Webhook 生效；签名串为「秒级时间戳 + '.' + 实际发送的原始 body」。
  // 每次调用（含重试）重新生成时间戳，保证重试请求的签名同样有效。
  if (channel.type === 'webhook' && config.signingSecret) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', String(config.signingSecret))
      .update(`${timestamp}.${rawBody}`, 'utf8')
      .digest('hex');
    headers[TIMESTAMP_HEADER] = timestamp;
    headers[SIGNATURE_HEADER] = `sha256=${signature}`;
    signatureHeaders.push(TIMESTAMP_HEADER, SIGNATURE_HEADER);
  }

  return {
    url,
    headers,
    authHeaders,
    signatureHeaders,
    body: rawBody,
    parsedBody: body,
  };
}

function classifyFetchError(err) {
  const cause = err?.cause || err;
  const code = String(cause?.code || err?.code || '').toUpperCase();
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError') return 'timeout';
  if (code.includes('ENOTFOUND') || code.includes('EAI_AGAIN')) return 'dns';
  if (
    code.includes('CERT') ||
    code.includes('TLS') ||
    code.includes('SSL') ||
    code === 'EPROTO' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT'
  ) {
    return 'tls';
  }
  return 'connect';
}

function classifySafeUrlError(err) {
  const message = String(err?.message || '');
  if (message.includes('内网') || message.includes('本地网络')) return 'blocked_private';
  if (message.includes('不合法') || message.includes('只支持') || message.includes('账号密码')) {
    return 'invalid_url';
  }
  if (message.includes('无法解析')) return 'dns';
  return 'invalid_url';
}

async function readResponseLimited(response) {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > MAX_RESPONSE_BYTES) {
    if (response.body) await response.body.cancel().catch(() => {});
    return { tooLarge: true, text: '' };
  }
  if (!response.body) return { tooLarge: false, text: '' };
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value?.byteLength || 0;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        return { tooLarge: true, text: '' };
      }
      if (value?.byteLength) chunks.push(Buffer.from(value));
    }
  } finally {
    if (typeof reader.releaseLock === 'function') reader.releaseLock();
  }
  return { tooLarge: false, text: Buffer.concat(chunks).toString('utf8') };
}

function parseJsonObject(text) {
  try {
    const parsed = JSON.parse(String(text || ''));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

const FEISHU_ERROR_MESSAGES = {
  9499: '飞书请求体格式错误，请检查配置。',
  19021: '飞书签名校验失败：本版本暂不支持签名校验，请改用『自定义关键词』并填写 Sub-Deck。',
  19022: '飞书 IP 白名单拦截：请把服务器出口 IP 加入白名单或关闭 IP 白名单。',
  19024: '飞书关键词不匹配：请把机器人关键词设为 Sub-Deck。',
  11232: '飞书限流（100 次/分钟、5 次/秒），请稍后重试。',
};

const PUSHPLUS_ERROR_MESSAGES = {
  903: 'PushPlus token 无效，请重新复制；不要连续重试，以免 IP 被限制。',
  905: 'PushPlus 账号未实名认证，请完成实名后再试。',
  900: 'PushPlus 账号触发限额/限制，请稍后再试。',
  888: 'PushPlus 积分不足，请充值或稍后再试。',
  999: 'PushPlus 服务端校验失败，请稍后重试。',
  401: 'PushPlus 未授权：请检查 token 或 IP 白名单。',
  403: 'PushPlus 未授权：请检查 token 或 IP 白名单。',
  500: 'PushPlus 系统异常，请稍后重试。',
};

function invalidResponse(status) {
  return {
    ok: false,
    kind: 'invalid_response',
    status,
    retryable: false,
    message: ERROR_MESSAGES.invalid_response,
  };
}

/** 飞书：HTTP 2xx 且响应 JSON code === 0（兼容旧字段 StatusCode）。 */
function interpretFeishuResponse(status, text) {
  const parsed = parseJsonObject(text);
  if (!parsed) return invalidResponse(status);
  const hasCode = Object.prototype.hasOwnProperty.call(parsed, 'code');
  const raw = hasCode ? parsed.code : parsed.StatusCode;
  if (raw === undefined || raw === null || raw === '') return invalidResponse(status);
  const code = Number(raw);
  if (!Number.isFinite(code)) return invalidResponse(status);
  if (code === 0) return { ok: true, kind: '', status, message: '' };
  return {
    ok: false,
    kind: 'business',
    status,
    retryable: false,
    code,
    message: FEISHU_ERROR_MESSAGES[code] || `飞书返回错误 ${code}`,
  };
}

/** PushPlus：HTTP 2xx 且响应 JSON code === 200；500 按可重试处理。 */
function interpretPushplusResponse(status, text) {
  const parsed = parseJsonObject(text);
  if (!parsed) return invalidResponse(status);
  if (parsed.code === undefined || parsed.code === null || parsed.code === '') {
    return invalidResponse(status);
  }
  const code = Number(parsed.code);
  if (!Number.isFinite(code)) return invalidResponse(status);
  if (code === 200) return { ok: true, kind: '', status, message: '' };
  return {
    ok: false,
    kind: 'business',
    status,
    retryable: code === 500,
    code,
    message: PUSHPLUS_ERROR_MESSAGES[code] || `PushPlus 返回错误 ${code}`,
  };
}

/**
 * 发送一次通知。最多 5 次重定向，逐跳做 SSRF 校验；Webhook 跨源重定向
 * 丢弃自定义鉴权头；飞书/PushPlus/ntfy/Bark/Gotify 遇到跨源重定向直接失败，
 * 避免把 URL 或请求体中的 token 发到新 host；单次尝试 10s 超时；响应体最多读 64KB。
 */
export async function deliverOnce({ channel, payload }) {
  const request = buildChannelRequest(channel, payload);
  if (!request.url) {
    return { ok: false, kind: 'invalid_url', status: 0, message: ERROR_MESSAGES.invalid_url };
  }

  // 固定官方 host 的渠道强制禁止内网，忽略数据库中的历史 allow_private 值；
  // ntfy/Bark/Gotify 自建服务器可逐渠道放行，但官方 ntfy.sh / api.day.app 仍强制阻断。
  let allowPrivate = false;
  if (channel.type === 'webhook') {
    allowPrivate = Boolean(channel.allowPrivate);
  } else if (NEW_CHANNEL_TYPES.has(channel.type)) {
    allowPrivate = isOfficialChannelHost(channel.type, request.url)
      ? false
      : Boolean(channel.allowPrivate);
  }
  const deadline = Date.now() + timing.timeoutMs;
  let current;
  try {
    current = await assertSafeUrl(request.url, { allowPrivate });
  } catch (err) {
    const kind = classifySafeUrlError(err);
    return { ok: false, kind, status: 0, message: errorReason(kind) };
  }

  let headers = { ...request.headers };
  for (let attempt = 0; attempt <= REDIRECT_LIMIT; attempt += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return { ok: false, kind: 'timeout', status: 0, message: ERROR_MESSAGES.timeout };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    let response;
    try {
      response = await fetch(current.href, {
        method: 'POST',
        redirect: 'manual',
        headers,
        body: request.body,
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const kind = classifyFetchError(err);
      return { ok: false, kind, status: 0, message: errorReason(kind) };
    } finally {
      clearTimeout(timer);
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (response.body) await response.body.cancel().catch(() => {});
      const location = response.headers.get('location');
      if (!location || attempt >= REDIRECT_LIMIT) {
        return { ok: false, kind: 'redirects', status: response.status, message: ERROR_MESSAGES.redirects };
      }
      let next;
      try {
        next = await assertSafeUrl(new URL(location, current).href, { allowPrivate });
      } catch (err) {
        const kind = classifySafeUrlError(err);
        return { ok: false, kind, status: 0, message: errorReason(kind) };
      }
      if (next.origin !== current.origin) {
        if (channel.type !== 'webhook') {
          return {
            ok: false,
            kind: 'redirects',
            status: response.status,
            message: '跨源重定向已阻止',
          };
        }
        // 鉴权头与签名头可能只对原站有效，跨源重定向一律丢弃，避免泄露。
        headers = { ...headers };
        for (const name of request.authHeaders) delete headers[name];
        for (const name of request.signatureHeaders) delete headers[name];
      }
      current = next;
      continue;
    }

    const limited = await readResponseLimited(response);
    if (limited.tooLarge) {
      return { ok: false, kind: 'too_large', status: response.status, message: ERROR_MESSAGES.too_large };
    }
    if (response.status >= 200 && response.status < 300) {
      if (channel.type === 'feishu') {
        return interpretFeishuResponse(response.status, limited.text);
      }
      if (channel.type === 'pushplus') {
        return interpretPushplusResponse(response.status, limited.text);
      }
      return { ok: true, kind: '', status: response.status, message: '' };
    }
    const kind = response.status >= 500 ? 'http_5xx' : 'http_4xx';
    return {
      ok: false,
      kind,
      status: response.status,
      message: errorReason(kind, { status: response.status }),
    };
  }
  return { ok: false, kind: 'redirects', status: 0, message: ERROR_MESSAGES.redirects };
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
  return type === 'pushplus'
    ? '测试通知已提交至 PushPlus，请在微信中确认'
    : '测试通知已发送';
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
      channel.id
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
    { unsaved: false }
  );
}

/** 测试草稿渠道：表单未保存时也可测试；编辑时留空的字段取已保存值。 */
export async function testDraftChannel(input = {}) {
  const id = input.id === undefined || input.id === null || input.id === '' ? null : Number(input.id);
  const existingRow = id ? getChannelRow(id) : null;
  if (id && !existingRow) throw new HttpError(404, '通知渠道不存在');
  const requestedType = input.type === undefined || input.type === null ? '' : String(input.type).trim();
  if (
    (requestedType && !isSupportedType(requestedType)) ||
    (!requestedType && existingRow && !isSupportedType(existingRow.type))
  ) {
    throw new HttpError(400, '该通知渠道类型已下线，无法发送测试');
  }
  const channel = buildTestChannelFromInput(input, existingRow);
  return runTest(channel, { unsaved: channel.unsaved });
}
