/* 订阅体检纯工具（复制旧实现公式，sha1 走 b3c/hash，避免 infra/crypto 单例）。 */
import { sha1Hex } from '../hash.js';

export const STATUS_LABELS = Object.freeze({
  ok: '正常',
  failed: '失败',
  unknown: '未知',
  local: '本地',
});

export const ERROR_KIND_LABELS = Object.freeze({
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
});

export function nowIso(clock = Date.now) {
  return new Date(clock()).toISOString();
}

export function firstUrlLine(value) {
  return (
    String(value || '')
      .split(/[\r\n]+/)
      .map((line) => line.trim())
      .find(Boolean) || ''
  );
}

export function hostOf(value) {
  try {
    return new URL(value).host;
  } catch {
    return '';
  }
}

export function sanitizeUserAgent(value) {
  return String(value || '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 512);
}

export function signatureOf({ url, ua, noFlow }) {
  return sha1Hex(
    JSON.stringify({
      url: firstUrlLine(url),
      ua: String(ua || '').trim(),
      noFlow: Boolean(noFlow),
    }),
  );
}

export function usedBytes(check) {
  if (!check) return null;
  if (check.upload === null || check.upload === undefined) return null;
  if (check.download === null || check.download === undefined) return null;
  return check.upload + check.download;
}

export function flowPercent(check) {
  const used = usedBytes(check);
  const total = check?.total;
  if (used === null || total === null || total === undefined || total <= 0) return null;
  return Math.round((used / total) * 1000) / 10;
}

export function expireInfo(check, now) {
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

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

export function clampText(value, max) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ') // eslint-disable-line no-control-regex -- 审计/响应剥离控制字符
    .trim()
    .slice(0, max);
}
