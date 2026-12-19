/* 公共插件路由路径/query 解析与安全校验（raw 与解码后双查，fail-closed）。 */
import { ID_PATTERN } from './manifest-common.js';
import {
  PUBLIC_HTTP_MAX_QUERY_BYTES,
  PUBLIC_HTTP_MAX_QUERY_KEYS,
  PUBLIC_HTTP_MAX_QUERY_KEY_CHARS,
  PUBLIC_HTTP_MAX_QUERY_VALUE_CHARS,
  PUBLIC_HTTP_MAX_SUBPATH_BYTES,
  PUBLIC_HTTP_MAX_TARGET_BYTES,
} from './plugin-http-limits.js';
import type { PublicHttpDenyReason } from './plugin-http-limits.js';

export type PublicQuery = Record<string, string | string[]>;

export interface PublicHttpTarget {
  id: string;
  path: string;
  query: PublicQuery;
  queryRaw: string;
}

export interface PublicHttpTargetError {
  ok: false;
  status: number;
  code: string;
  reason: PublicHttpDenyReason;
  id: string | null;
}

export type PublicHttpTargetResult = { ok: true; target: PublicHttpTarget } | PublicHttpTargetError;

const PREFIX = '/plugin-http/';
const CONTROL = /[\u0000-\u001f\u007f]/; // eslint-disable-line no-control-regex -- 拒绝控制字符
const PATH_FORBIDDEN = /[\\\u0000-\u001f\u007f]/; // eslint-disable-line no-control-regex -- 拒绝反斜杠/控制字符
const PERCENT_SEPARATOR = /%(?:2f|5c|00)/i;
const BAD_PERCENT = /%(?![0-9a-fA-F]{2})/;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function fail(
  status: number,
  code: string,
  reason: PublicHttpDenyReason,
  id: string | null,
): PublicHttpTargetError {
  return { ok: false, status, code, reason, id };
}

function splitRawUrl(rawUrl: string): { pathname: string; query: string } | null {
  if (!rawUrl.startsWith('/') || rawUrl.includes('#')) return null;
  const index = rawUrl.indexOf('?');
  const pathname = index < 0 ? rawUrl : rawUrl.slice(0, index);
  const query = index < 0 ? '' : rawUrl.slice(index + 1);
  return { pathname, query };
}

function rawPathProblem(pathname: string): boolean {
  return (
    PATH_FORBIDDEN.test(pathname) ||
    pathname.includes('//') ||
    PERCENT_SEPARATOR.test(pathname) ||
    BAD_PERCENT.test(pathname)
  );
}

function decodeSegment(segment: string): string | null {
  if (segment === '.' || segment === '..') return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return null;
  }
  if (
    decoded === '.' ||
    decoded === '..' ||
    decoded.includes('/') ||
    decoded.includes('\\') ||
    decoded.includes('%') ||
    CONTROL.test(decoded)
  ) {
    return null;
  }
  return decoded;
}

/** 校验并规范化子路径（path 保留尾斜杠与大小写）；非法返回 null。 */
export function validatePublicHttpPath(rawSub: string): string | null {
  if (rawSub === '' || rawSub === '/') return '/';
  if (!rawSub.startsWith('/')) return null;
  if (Buffer.byteLength(rawSub, 'utf8') > PUBLIC_HTTP_MAX_SUBPATH_BYTES) return null;
  if (PATH_FORBIDDEN.test(rawSub) || rawSub.includes('//') || BAD_PERCENT.test(rawSub)) return null;
  const trailing = rawSub.endsWith('/');
  const parts = rawSub.slice(1).split('/');
  const core = trailing ? parts.slice(0, -1) : parts;
  if (core.length === 0) return '/';
  if (core.some((item) => item.length === 0)) return null;
  const decoded: string[] = [];
  for (const segment of core) {
    const value = decodeSegment(segment);
    if (value === null) return null;
    decoded.push(value);
  }
  const path = `/${decoded.join('/')}${trailing ? '/' : ''}`;
  return Buffer.byteLength(path, 'utf8') > PUBLIC_HTTP_MAX_SUBPATH_BYTES ? null : path;
}

function decodeQueryPart(raw: string): string | null {
  if (BAD_PERCENT.test(raw)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw.replaceAll('+', ' '));
  } catch {
    return null;
  }
  if (CONTROL.test(decoded)) return null;
  return decoded;
}

/** 严格 URLSearchParams 语义解析：重复键按出现顺序数组，拒绝原型污染键与超限。 */
export function parsePublicQuery(raw: string): { ok: true; query: PublicQuery } | { ok: false } {
  if (raw === '') return { ok: true, query: {} };
  if (Buffer.byteLength(raw, 'utf8') > PUBLIC_HTTP_MAX_QUERY_BYTES) return { ok: false };
  const pairs = raw.split('&').filter((item) => item.length > 0);
  if (pairs.length > PUBLIC_HTTP_MAX_QUERY_KEYS) return { ok: false };
  const query: PublicQuery = {};
  const seen = new Set<string>();
  for (const pair of pairs) {
    const eq = pair.indexOf('=');
    const rawKey = eq < 0 ? pair : pair.slice(0, eq);
    const rawValue = eq < 0 ? '' : pair.slice(eq + 1);
    const key = decodeQueryPart(rawKey);
    const value = decodeQueryPart(rawValue);
    if (key === null || value === null) return { ok: false };
    if (DANGEROUS_KEYS.has(key)) return { ok: false };
    if (key.length === 0 || key.length > PUBLIC_HTTP_MAX_QUERY_KEY_CHARS) return { ok: false };
    if (value.length > PUBLIC_HTTP_MAX_QUERY_VALUE_CHARS) return { ok: false };
    seen.add(key);
    const existing = Object.hasOwn(query, key) ? query[key] : undefined;
    if (existing === undefined) query[key] = value;
    else if (Array.isArray(existing)) existing.push(value);
    else query[key] = [existing, value];
  }
  if (seen.size > PUBLIC_HTTP_MAX_QUERY_KEYS) return { ok: false };
  return { ok: true, query };
}

/** 仅用于错误审计定位：从原始 target 安全提示插件 id（不参与路由）。 */
export function extractPublicHttpIdHint(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith(PREFIX)) return null;
  const rest = rawUrl.slice(PREFIX.length).split(/[/?#]/)[0];
  return ID_PATTERN.test(rest) ? rest : null;
}

export function parsePublicHttpTarget(rawUrl: unknown): PublicHttpTargetResult {
  const idHint = extractPublicHttpIdHint(rawUrl);
  if (typeof rawUrl !== 'string') return fail(400, 'invalid_path', 'invalid_path', idHint);
  const split = splitRawUrl(rawUrl);
  if (Buffer.byteLength(rawUrl, 'utf8') > PUBLIC_HTTP_MAX_TARGET_BYTES) {
    const queryTooLong =
      split && Buffer.byteLength(split.query, 'utf8') > PUBLIC_HTTP_MAX_QUERY_BYTES;
    return queryTooLong
      ? fail(400, 'invalid_query', 'invalid_query', idHint)
      : fail(400, 'invalid_path', 'invalid_path', idHint);
  }
  if (!split) return fail(400, 'invalid_path', 'invalid_path', idHint);
  if (rawPathProblem(split.pathname)) return fail(400, 'invalid_path', 'invalid_path', idHint);
  if (split.pathname === '/plugin-http' || split.pathname === '/plugin-http/') {
    return fail(404, 'not_found', 'not_found', null);
  }
  if (!split.pathname.startsWith(PREFIX)) return fail(404, 'not_found', 'not_found', null);
  const rest = split.pathname.slice(PREFIX.length);
  const slash = rest.indexOf('/');
  const rawId = slash < 0 ? rest : rest.slice(0, slash);
  if (rawId === '.' || rawId === '..') return fail(400, 'invalid_path', 'invalid_path', null);
  if (!ID_PATTERN.test(rawId)) return fail(404, 'not_found', 'not_found', null);
  const rawSub = slash < 0 ? '' : rest.slice(slash);
  const path = validatePublicHttpPath(rawSub);
  if (path === null) return fail(400, 'invalid_path', 'invalid_path', rawId);
  if (Buffer.byteLength(split.query, 'utf8') > PUBLIC_HTTP_MAX_QUERY_BYTES) {
    return fail(400, 'invalid_query', 'invalid_query', rawId);
  }
  const parsedQuery = parsePublicQuery(split.query);
  if (!parsedQuery.ok) return fail(400, 'invalid_query', 'invalid_query', rawId);
  return {
    ok: true,
    target: { id: rawId, path, query: parsedQuery.query, queryRaw: split.query },
  };
}
