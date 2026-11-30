// 渠道配置解析/掩码/官方 host 判定（S6-6b-1 自 src/notifications.js 搬入）。
import { decryptSecret } from '../../../infra/crypto.js';
import {
  BARK_OFFICIAL_HOST,
  NOTIFICATION_EVENTS,
  NOTIFICATION_TYPES,
  NTFY_OFFICIAL_HOST,
} from './constants.js';

export function nowIso() {
  return new Date().toISOString();
}

export function clampText(value, max) {
  const text = String(value ?? '').trim();
  return text.length > max ? text.slice(0, max) : text;
}

export function parseConfig(row) {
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
    return new URL(String(value || '')).hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return '';
  }
}

/** 官方 host 归一化：去尾点、转小写（URL 已做 IDNA）；任一官方域名命中即 true。 */
export function isOfficialNotificationHost(value) {
  const host = urlHostname(value);
  return host === NTFY_OFFICIAL_HOST || host === BARK_OFFICIAL_HOST;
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
