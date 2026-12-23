/* L2 插件页面：/plugin-ui 静态安全解析、/plugin-api token 校验与 handleApi 转发。 */
import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from '../../infra/errors.js';
import { pluginError } from './errors.js';
import type { ServiceContext } from './service-context.js';
import { getHostRecord } from './store.js';
import type { HostPluginRecord } from './store.js';
import { ID_SAFE_PATTERN, VERSION_SAFE_PATTERN, versionRoot } from './paths.js';

const CONTENT_TYPES: Readonly<Record<string, string>> = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
});

const MAX_STATIC_BYTES = 20 * 1024 * 1024;

function contentTypeFor(file: string): string {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

interface StaticFileResult {
  buffer: Buffer;
  contentType: string;
  cacheControl: string;
}

function lstatNoSymlink(target: string): fs.Stats | null {
  try {
    const stat = fs.lstatSync(target);
    return stat.isSymbolicLink() ? null : stat;
  } catch {
    return null;
  }
}

/** 可服务静态根（包根约定）：`ui/` 浏览器页面、`lib/` 前后端共享同构纯逻辑；URL 首段即根名。 */
const STATIC_ROOTS: readonly string[] = Object.freeze(['ui', 'lib']);

function splitStaticPath(rawWildcard: string): string[] | null {
  if (rawWildcard.length > 500) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawWildcard);
  } catch {
    return null;
  }
  if (decoded.includes('%') || decoded.includes('\\') || decoded.includes('\0')) return null;
  // eslint-disable-next-line no-control-regex -- 有意拒绝控制字符
  if (/[\u0000-\u001f\u007f]/.test(decoded)) return null;
  const trimmed = decoded.replace(/^\/+/, '');
  if (!trimmed || trimmed.endsWith('/')) return null;
  const segments = trimmed.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || segment.startsWith('.')) return null;
    if (segment.length > 120) return null;
  }
  return segments;
}

export function readPluginStaticFile(
  ctx: ServiceContext,
  id: string,
  rawWildcard: string,
): StaticFileResult | null {
  const record = getHostRecord(ctx.db, id);
  if (!record || !record.enabled || !record.manifest.ui?.entry) return null;
  // 畸形 DB 行（非法 id/版本）按未找到处理，不抛出 422 或暴露内部校验信息。
  if (
    !ID_SAFE_PATTERN.test(id) ||
    !VERSION_SAFE_PATTERN.test(String(record.manifest.version || ''))
  ) {
    return null;
  }
  const segments = splitStaticPath(String(rawWildcard || ''));
  if (!segments) return null;
  // 首段决定服务根：ui/ 或 lib/；其余防护对两个根逐条一致（含跨根路径 `ui/../lib` 被 .. 段拒绝）。
  const rootName = segments[0];
  if (!STATIC_ROOTS.includes(rootName)) return null;
  const versionDir = versionRoot(ctx.dataDir, id, record.manifest.version);
  const rootDir = path.join(versionDir, rootName);
  // 所选根目录本身单独校验：非目录（含符号链接/普通文件/不存在）一律与未找到同响应。
  const rootStat = lstatNoSymlink(rootDir);
  if (!rootStat?.isDirectory()) return null;
  const file = resolveStaticFileUnderRoot(versionDir, rootDir, segments);
  if (!file) return null;
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  } catch {
    return null;
  }
  try {
    const buffer = fs.readFileSync(fd);
    const ext = path.extname(file).toLowerCase();
    return {
      buffer,
      contentType: contentTypeFor(file),
      cacheControl:
        ext === '.html' || ext === '.js' || ext === '.mjs' || ext === '.css'
          ? 'no-store'
          : 'no-cache',
    };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 从所选静态根解析目标文件：逐段 lstat 拒绝符号链接、大小上限、
 * realpath 包围（边界 = 所选根 ui/ 或 lib/ 本身，不得放宽为版本目录）。
 */
function resolveStaticFileUnderRoot(
  versionDir: string,
  rootDir: string,
  segments: readonly string[],
): string | null {
  let current = versionDir;
  for (const segment of segments) {
    current = path.join(current, segment);
    const stat = lstatNoSymlink(current);
    if (!stat) return null;
  }
  const finalStat = lstatNoSymlink(current);
  if (!finalStat?.isFile() || finalStat.size > MAX_STATIC_BYTES) return null;
  let realRootDir: string;
  let realFile: string;
  try {
    realRootDir = fs.realpathSync(rootDir);
    realFile = fs.realpathSync(current);
  } catch {
    return null;
  }
  if (realFile !== realRootDir && !realFile.startsWith(`${realRootDir}${path.sep}`)) return null;
  return current;
}

const ALLOWED_API_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

export interface PluginApiInput {
  method: string;
  subpath: string;
  query: Record<string, unknown>;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  contentType: string;
}

export interface PluginApiOutput {
  status: number;
  contentType: string;
  body: string;
}

function parseAuthHeader(headers: Record<string, string | string[] | undefined>): string {
  const raw = headers.authorization;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return '';
  const match = /^Bearer\s+(\S+)$/i.exec(value.trim());
  return match ? match[1] : '';
}

function safeSubpath(raw: string): string | null {
  const sub = raw.startsWith('/') ? raw : `/${raw}`;
  if (sub.length > 1000) return null;
  if (sub.includes('\\') || sub.includes('\0')) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(sub);
  } catch {
    return null;
  }
  if (decoded.includes('..') || decoded.includes('\\')) return null;
  // eslint-disable-next-line no-control-regex -- 有意拒绝控制字符
  if (/[\u0000-\u001f\u007f]/.test(decoded)) return null;
  return sub;
}

const API_DENY_WINDOW_MS = 60_000;
const API_DENY_MAX_ENTRIES = 2000;
const API_PER_PLUGIN_LIMIT = 240;

function denyAudit(
  ctx: ServiceContext,
  id: string,
  recordVersion: string | null,
  reason: string,
): void {
  const now = ctx.clock();
  const throttle = ctx.apiDenyThrottle;
  if (throttle.size >= API_DENY_MAX_ENTRIES) {
    for (const [key, last] of throttle) {
      if (now - last >= API_DENY_WINDOW_MS) throttle.delete(key);
    }
    while (throttle.size >= API_DENY_MAX_ENTRIES) {
      const oldest = throttle.keys().next().value;
      if (oldest === undefined) break;
      throttle.delete(oldest);
    }
  }
  const key = `${id}:${reason}`;
  const last = throttle.get(key);
  if (last !== undefined && now - last < API_DENY_WINDOW_MS) return;
  throttle.set(key, now);
  const record = getHostRecord(ctx.db, id);
  const version = recordVersion || record?.manifest.version || '';
  ctx.audit.write('plugin_host.api_denied', id, {
    pluginId: id,
    ...(version ? { version } : {}),
    method: 'plugin-api',
    reason,
    result: 'denied',
  });
}

function checkPluginApiRate(ctx: ServiceContext, id: string): void {
  const now = ctx.clock();
  const buckets = ctx.apiRateBuckets;
  if (buckets.size >= API_DENY_MAX_ENTRIES) {
    for (const [key, bucket] of buckets) {
      if (now - bucket.start >= API_DENY_WINDOW_MS) buckets.delete(key);
    }
    while (buckets.size >= API_DENY_MAX_ENTRIES) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
  }
  let bucket = buckets.get(id);
  if (!bucket || now - bucket.start >= API_DENY_WINDOW_MS) bucket = { start: now, count: 0 };
  if (bucket.count >= API_PER_PLUGIN_LIMIT) {
    buckets.set(id, bucket);
    denyAudit(ctx, id, null, 'rate_limited');
    throw pluginError('rate_limited', { message: '请求过于频繁' });
  }
  bucket.count += 1;
  buckets.set(id, bucket);
}

function mapChildError(err: unknown): unknown {
  const code = String(
    (err as { extra?: { code?: unknown }; code?: unknown })?.extra?.code ||
      (err as { code?: unknown })?.code ||
      'internal',
  );
  if (code === 'not_found') return pluginError('not_found', { message: '插件未提供 API' });
  if (code === 'not_ready') return pluginError('not_ready', { message: '插件尚未就绪' });
  if (code === 'timeout') return new HttpError(504, '插件响应超时', { code: 'timeout' });
  if (code === 'invalid_params')
    return pluginError('invalid_params', { message: '插件响应格式无效' });
  if (code === 'rate_limited') return pluginError('rate_limited', { message: '请求过于频繁' });
  return pluginError('internal', { message: '插件处理失败' });
}

function requireApiRecord(ctx: ServiceContext, id: string): HostPluginRecord {
  const record = getHostRecord(ctx.db, id);
  if (!record) throw pluginError('not_found', { message: '插件不存在' });
  return record;
}

function requireApiMethod(
  ctx: ServiceContext,
  id: string,
  record: HostPluginRecord,
  input: PluginApiInput,
): string {
  const method = String(input.method || '').toUpperCase();
  if (!ALLOWED_API_METHODS.has(method)) {
    denyAudit(ctx, id, record.manifest.version, 'method_not_allowed');
    throw new HttpError(405, '请求方法不被允许', { code: 'method_not_allowed' });
  }
  return method;
}

function verifyApiToken(
  ctx: ServiceContext,
  id: string,
  record: HostPluginRecord,
  headers: PluginApiInput['headers'],
): void {
  const token = parseAuthHeader(headers);
  if (!token) {
    denyAudit(ctx, id, record.manifest.version, 'invalid_token');
    throw pluginError('invalid_token', { message: '插件访问令牌无效' });
  }
  const verified = ctx.tokenStore.verify(token);
  if (!verified) {
    denyAudit(ctx, id, record.manifest.version, 'invalid_token');
    throw pluginError('invalid_token', { message: '插件访问令牌无效' });
  }
  if (verified.pluginId !== id) {
    denyAudit(ctx, id, record.manifest.version, 'cross_plugin');
    throw pluginError('permission_denied', { message: '令牌不属于该插件' });
  }
  if (verified.generation !== ctx.runtime.generationOf(id)) {
    denyAudit(ctx, id, record.manifest.version, 'invalid_token');
    throw pluginError('invalid_token', { message: '插件访问令牌已失效' });
  }
}

function requireApiSubpath(
  ctx: ServiceContext,
  id: string,
  record: HostPluginRecord,
  input: PluginApiInput,
): string {
  if (!record.enabled) {
    denyAudit(ctx, id, record.manifest.version, 'not_ready');
    throw pluginError('not_ready', { message: '插件尚未就绪' });
  }
  const subpath = safeSubpath(String(input.subpath || '/'));
  if (!subpath) {
    denyAudit(ctx, id, record.manifest.version, 'invalid_path');
    throw pluginError('invalid_params', { message: '插件 API 路径无效' });
  }
  if (Buffer.byteLength(input.body || '', 'utf8') > 1024 * 1024) {
    denyAudit(ctx, id, record.manifest.version, 'payload_too_large');
    throw new HttpError(413, '请求体过大', { code: 'payload_too_large' });
  }
  return subpath;
}

function forwardHeadersOf(input: PluginApiInput, contentType: string): Record<string, string> {
  const forwardHeaders: Record<string, string> = {};
  if (contentType) forwardHeaders['content-type'] = contentType.slice(0, 200);
  const accept = input.headers.accept;
  if (typeof accept === 'string') forwardHeaders.accept = accept.slice(0, 200);
  return forwardHeaders;
}

function rethrowApiError(
  ctx: ServiceContext,
  id: string,
  record: HostPluginRecord,
  err: unknown,
): never {
  if ((err as { extra?: { code?: string } })?.extra?.code) {
    if ((err as { extra?: { code?: string } }).extra?.code === 'not_ready') {
      denyAudit(ctx, id, record.manifest.version, 'not_ready');
    }
    throw err;
  }
  const mapped = mapChildError(err);
  const code = String((mapped as { extra?: { code?: string } })?.extra?.code || '');
  if (code === 'not_ready' || code === 'invalid_params') {
    denyAudit(
      ctx,
      id,
      record.manifest.version,
      code === 'not_ready' ? 'not_ready' : 'invalid_params',
    );
  }
  throw mapped;
}

export async function handlePluginApi(
  ctx: ServiceContext,
  id: string,
  input: PluginApiInput,
): Promise<PluginApiOutput> {
  const record = requireApiRecord(ctx, id);
  // 未认证请求不占插件额度（裁决一）：限流只在令牌校验通过后计数；已认证请求
  // 一律占额度（含之后的方法不允许/路径无效/请求体过大/插件未就绪）。
  verifyApiToken(ctx, id, record, input.headers);
  checkPluginApiRate(ctx, id);
  const method = requireApiMethod(ctx, id, record, input);
  const subpath = requireApiSubpath(ctx, id, record, input);
  const contentType = String(input.headers['content-type'] || input.contentType || '');
  const forwardHeaders = forwardHeadersOf(input, contentType);
  try {
    return await ctx.runtime.handleApi(id, {
      method,
      path: subpath,
      query: input.query || {},
      headers: forwardHeaders,
      body: input.body || '',
      contentType: contentType.split(';')[0].trim().toLowerCase(),
    });
  } catch (err) {
    return rethrowApiError(ctx, id, record, err);
  }
}
