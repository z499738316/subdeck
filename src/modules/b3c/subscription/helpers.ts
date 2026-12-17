/* 订阅体检纯工具（复制旧实现公式，sha1 走 b3c/hash，避免 infra/crypto 单例）。 */
import { sha1Hex } from '../hash.js';

export const STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  ok: '正常',
  failed: '失败',
  unknown: '未知',
  local: '本地',
});

export const ERROR_KIND_LABELS: Readonly<Record<string, string>> = Object.freeze({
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

/** 体检检查项（DB 行视图/通知 payload）的宽松读取形状。 */
export interface SubscriptionCheckLike {
  status?: string;
  upload?: number | null;
  download?: number | null;
  total?: number | null;
  expire?: number | null;
  noFlow?: boolean;
  checkedAt?: string;
  ttfbMs?: number;
}

export interface ExpireInfo {
  value: number | null;
  known: boolean;
  expired: boolean;
  daysLeft: number | null;
  noExpiry?: boolean;
}

export function nowIso(clock: () => number = Date.now): string {
  return new Date(clock()).toISOString();
}

/** 订阅 URL 行拆分：与后端校验一致，按 CR/LF 任意组合分行并忽略空行。 */
export function urlLines(value: unknown): string[] {
  return String(value || '')
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function firstUrlLine(value: unknown): string {
  return urlLines(value)[0] || '';
}

export function hostOf(value: string | URL): string {
  try {
    return new URL(value).host;
  } catch {
    return '';
  }
}

export function sanitizeUserAgent(value: unknown): string {
  return String(value || '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 512);
}

export function signatureOf({
  url,
  ua,
  noFlow,
}: {
  url?: unknown;
  ua?: unknown;
  noFlow?: unknown;
}): string {
  return sha1Hex(
    JSON.stringify({
      url: firstUrlLine(url),
      ua: String(ua || '').trim(),
      noFlow: Boolean(noFlow),
    }),
  );
}

export function usedBytes(check: SubscriptionCheckLike | null | undefined): number | null {
  if (!check) return null;
  if (check.upload === null || check.upload === undefined) return null;
  if (check.download === null || check.download === undefined) return null;
  return check.upload + check.download;
}

export function flowPercent(check: SubscriptionCheckLike | null | undefined): number | null {
  const used = usedBytes(check);
  const total = check?.total;
  if (used === null || total === null || total === undefined || total <= 0) return null;
  return Math.round((used / total) * 1000) / 10;
}

export function expireInfo(
  check: SubscriptionCheckLike | null | undefined,
  now: number,
): ExpireInfo {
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

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

export { clampText } from '../../../shared/string.js';
