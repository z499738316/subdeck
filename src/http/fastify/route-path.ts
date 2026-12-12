/*
 * 3.0 路由路径判定（从 errors.js 抽出，控制单文件规模）。
 * - 404/405 用“去 query → 解码一次”的 pathname 判定；
 * - 405 只匹配显式 API 路由模板，静态 wildcard/挂载根不在白名单内；
 * - 外部冻结面用严格前缀识别，供 notFound 与框架错误出口共用。
 * - 4.1.0 起不再识别 `/deck` 前缀：旧路径全部落到 404，不做任何兼容。
 */

const API_ROUTE_PATTERN = /^\/api(?:\/|$)/;

// 外部冻结面（严格前缀 + 段边界；禁止 `/api/*` 通配）。notFound 与框架错误出口共用。
// 只保留 4.1 新路径；旧 `/api/host/*`、`/i`、`/status-page` 不再识别为外部面。
const EXTERNAL_PREFIXES: ReadonlyArray<string[]> = Object.freeze([
  ['report', '/api/v1/host/report'],
  ['agent', '/api/v1/host/agent'],
  ['install-link', '/install'],
  ['status-page', '/status'],
  ['public', '/sub'],
  ['public', '/profile'],
  ['public', '/rules'],
  ['public', '/tvbox'],
  ['public', '/booksource'],
  ['public', '/opml'],
  ['public', '/raw'],
]);

// 与 fastify-app.js 注册的 routerOptions.maxParamLength 保持一致（单来源在本文件）。
export const MAX_PARAM_LENGTH = 4096;

/** 路由清单条目 seam：404/405 只读取 url 与 methods。 */
interface RouteManifestEntry {
  url?: string;
  methods?: unknown[] | null;
}

interface RouteMatchState {
  methods: string[];
  overlong: boolean;
}

export function rawPathname(rawUrl: unknown) {
  const text = String(rawUrl ?? '');
  const index = text.indexOf('?');
  return index < 0 ? text : text.slice(0, index);
}

/** 只解码一次；非法百分号编码返回 null。 */
export function decodePathname(rawUrl: unknown) {
  const raw = rawPathname(rawUrl);
  if (!raw.startsWith('/')) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export function isApiPath(pathname: unknown) {
  return API_ROUTE_PATTERN.test(String(pathname || ''));
}

/** 返回外部面类别（report/agent/install-link/status-page/public/ai/mcp）或 null。 */
export function externalKindOfPathname(pathname: unknown): string | null {
  const raw = String(pathname ?? '');
  // `/ai` 与 `/mcp` 只按原始 URL 严格字面识别，不做前缀剥离；`/mcpfoo` 不命中（段边界）。
  if (raw === '/ai' || raw.startsWith('/ai/')) return 'ai';
  if (raw === '/mcp' || raw.startsWith('/mcp/')) return 'mcp';
  if (!raw.startsWith('/')) return null;
  for (const [kind, prefix] of EXTERNAL_PREFIXES) {
    if (raw === prefix || raw.startsWith(`${prefix}/`)) return kind;
  }
  return null;
}

export function isExternalPath(pathname: unknown) {
  return externalKindOfPathname(pathname) !== null;
}

/**
 * 匹配显式 API 路由模板（`/:param` 段）。返回 { overlong }：
 * overlong 表示路径段超过 maxParamLength——静态 wildcard 会先兜住超长参数，
 * 使 find-my-way 的 onMaxParamLength 不可达，这里按同一语义补发 414。
 */
function matchRoute(routeUrl: unknown, pathname: unknown, maxParamLength: number) {
  const routeSegments = String(routeUrl).split('/');
  const pathSegments = String(pathname).split('/');
  if (routeSegments.length !== pathSegments.length) return null;
  let overlong = false;
  for (let index = 0; index < routeSegments.length; index += 1) {
    const routeSegment = routeSegments[index];
    const value = pathSegments[index];
    if (routeSegment === '*') return { overlong };
    if (routeSegment.startsWith(':')) {
      if (!value) return null;
      const constraint = routeSegment.match(/^:[A-Za-z0-9_]+(?:\((.*)\))?$/);
      if (constraint && constraint[1]) {
        let matched: boolean;
        try {
          matched = new RegExp(`^(?:${constraint[1]})$`).test(value);
        } catch {
          matched = false;
        }
        if (!matched) return null;
      }
      if (value.length > maxParamLength) overlong = true;
    } else if (routeSegment !== value) {
      return null;
    }
  }
  return { overlong };
}

/** 405/414 共用：只匹配显式 API 路由（静态 wildcard/挂载根不在白名单内）。 */
export function matchApiRoute(
  routeManifest: RouteManifestEntry[] | null | undefined,
  pathname: unknown,
  maxParamLength = MAX_PARAM_LENGTH,
): RouteMatchState {
  const methods = new Set<string>();
  let overlong = false;
  for (const route of routeManifest || []) {
    if (typeof route.url !== 'string' || !API_ROUTE_PATTERN.test(route.url)) continue;
    const match = matchRoute(route.url, pathname, maxParamLength);
    if (!match) continue;
    if (match.overlong) overlong = true;
    for (const method of route.methods || []) methods.add(String(method).toUpperCase());
  }
  return { methods: [...methods].sort(), overlong };
}
