import { sha1 } from '../../../infra/crypto.js';

export { safeHost } from '../../../shared/net-guard.js';
export { clampText } from '../../../shared/string.js';

/* 书源体检共享小工具（S6-6b-2 自 src/book-source-checks.js 原样移出）。 */

export function nowIso() {
  return new Date().toISOString();
}

export function isoFrom(ms) {
  return new Date(ms).toISOString();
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
