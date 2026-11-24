import { sha1 } from '../../../infra/crypto.js';

/*
 * 订阅体检共享小工具（S6-6b-2 自 src/subscription-checks.js 原样移出）。
 * URL 行提取/host/UA 清洗/签名/TTFB 中位数/流量与到期派生保持原公式与舍入。
 */

export function nowIso() {
  return new Date().toISOString();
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
  return sha1(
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
