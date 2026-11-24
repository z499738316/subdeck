import { sha1 } from '../../../infra/crypto.js';

/* 书源体检共享小工具（S6-6b-2 自 src/book-source-checks.js 原样移出）。 */

export function nowIso() {
  return new Date().toISOString();
}

export function isoFrom(ms) {
  return new Date(ms).toISOString();
}

export function clampText(value, max) {
  return (
    String(value ?? '')
      // eslint-disable-next-line no-control-regex -- 有意匹配 C0 控制字符与 DEL，替换/拒绝不可见字符
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .trim()
      .slice(0, max)
  );
}

export function safeHost(value) {
  try {
    return new URL(String(value)).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function isRetryable(result) {
  if (!result) return false;
  if (result.incomplete || result.cancelled) return false;
  if (
    ['dns_error', 'tls_error', 'connect_error', 'connect_timeout', 'http_5xx'].includes(
      result.reasonCode,
    )
  ) {
    return true;
  }
  return false;
}

export function hashOf(url) {
  return sha1(String(url ?? '').trim());
}
