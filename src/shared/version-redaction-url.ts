/*
 * 版本快照共享 URL 脱敏（普通聚合与 MCP 版本共用）：
 * 调用 version-redaction-scan.ts 扫描 URL/协议相对/嵌套编码凭据，替换 userinfo、敏感参数与敏感嵌套值。
 * 自由文本见 version-redaction-free.ts；结构化递归与失败关闭见 version-redaction.ts。
 */
import {
  isMaskedText,
  isSensitiveQueryKey,
  decodeVariants,
  REDACTION_MARKER,
  safeDecode,
  splitAuthority,
  splitUrlToken,
} from './version-redaction-text.js';
import { scanUrlTokens, valueContainsSensitiveMaterial } from './version-redaction-scan.js';

function maskAuthority(authority: string): string {
  const auth = splitAuthority(authority);
  if (auth.userinfo !== null) return `${REDACTION_MARKER}@${auth.host}`;
  for (const variant of decodeVariants(authority)) {
    if (variant === authority) continue;
    const decoded = splitAuthority(variant);
    if (decoded.userinfo !== null) return `${REDACTION_MARKER}@${decoded.host}`;
  }
  return authority;
}

function maskPath(path: string): string {
  if (!path || isMaskedText(path)) return path;
  return valueContainsSensitiveMaterial(path) ? REDACTION_MARKER : path;
}

function maskQueryPair(pair: string): string {
  if (!pair) return pair;
  const eq = pair.indexOf('=');
  if (eq < 0) {
    if (isMaskedText(pair)) return pair;
    return valueContainsSensitiveMaterial(pair) ? REDACTION_MARKER : pair;
  }
  const rawKey = pair.slice(0, eq);
  const value = pair.slice(eq + 1);
  if (isMaskedText(rawKey)) return pair;
  if (valueContainsSensitiveMaterial(rawKey)) return `${REDACTION_MARKER}=${REDACTION_MARKER}`;
  if (isSensitiveQueryKey(rawKey)) return `${rawKey}=${REDACTION_MARKER}`;
  if (!isMaskedText(value) && valueContainsSensitiveMaterial(value)) {
    return `${rawKey}=${REDACTION_MARKER}`;
  }
  return pair;
}

function maskQueryString(query: string): string {
  if (!query) return query;
  return query.split('&').map(maskQueryPair).join('&');
}

function maskFragmentPair(match: string, sep: string, rawKey: string, value: string): string {
  if (isMaskedText(rawKey)) return match;
  if (valueContainsSensitiveMaterial(rawKey))
    return `${sep}${REDACTION_MARKER}=${REDACTION_MARKER}`;
  if (isSensitiveQueryKey(safeDecode(rawKey))) return `${sep}${rawKey}=${REDACTION_MARKER}`;
  if (!isMaskedText(value) && valueContainsSensitiveMaterial(value)) {
    return `${sep}${rawKey}=${REDACTION_MARKER}`;
  }
  return match;
}

function maskFragmentString(fragment: string): string {
  if (!fragment) return fragment;
  const prefixed = `#${fragment}`;
  const masked = prefixed.replace(
    /([?&#])([^=&?#\s]+)=([^&?#]*)/g,
    (match, sep: string, rawKey: string, value: string) =>
      maskFragmentPair(match, sep, rawKey, value),
  );
  return masked.startsWith('#') ? masked.slice(1) : masked;
}

function maskUrlToken(raw: string): string {
  const parsed = splitUrlToken(raw);
  if (!parsed) return raw;
  const authority = maskAuthority(parsed.authority);
  const path = maskPath(parsed.path);
  const query = parsed.query === null ? null : maskQueryString(parsed.query);
  const fragment = parsed.fragment === null ? null : maskFragmentString(parsed.fragment);
  return `${parsed.prefix}//${authority}${path}${
    query === null ? '' : `?${query}`
  }${fragment === null ? '' : `#${fragment}`}`;
}

export function sanitizeUrlOccurrences(text: string): string {
  if (!text.includes('://') && !text.includes('//')) return text;
  const tokens = scanUrlTokens(text);
  if (!tokens.length) return text;
  let out = '';
  let position = 0;
  for (const token of tokens) {
    if (token.start < position) continue;
    out += text.slice(position, token.start);
    out += maskUrlToken(token.raw);
    position = token.end;
  }
  out += text.slice(position);
  return out;
}
