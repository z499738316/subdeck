/*
 * 3.0 路由路径判定（从 errors.js 抽出，控制单文件规模）。
 * - 404/405 用“去 query → 解码一次”的 pathname 判定；
 * - 405 只匹配显式 API 路由模板，静态 wildcard/挂载根不在白名单内；
 * - 外部冻结面用严格前缀识别，供 notFound 与框架错误出口共用。
 */

const API_ROUTE_PATTERN = /^\/(?:deck\/)?api(?:\/|$)/;

// 外部冻结面（严格前缀 + 段边界；禁止 `/api/*` 通配）。notFound 与框架错误出口共用。
// public：B6a 公开订阅家族（根路径，旧入口在框架级解析失败时输出纯文本 404，不落 3.0 JSON）。
const EXTERNAL_PREFIXES = Object.freeze([
  ['report', '/api/host/report'],
  ['report', '/api/v1/host/report'],
  ['agent', '/api/host/agent'],
  ['agent', '/api/v1/host/agent'],
  ['install-link', '/i'],
  ['install-link', '/install'],
  ['status-page', '/status-page'],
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

function withoutDeckPrefix(pathname) {
  if (pathname === '/deck') return '/';
  if (pathname.startsWith('/deck/')) return pathname.slice('/deck'.length);
  return pathname;
}

export function rawPathname(rawUrl) {
  const text = String(rawUrl ?? '');
  const index = text.indexOf('?');
  return index < 0 ? text : text.slice(0, index);
}

/** 只解码一次；非法百分号编码返回 null。 */
export function decodePathname(rawUrl) {
  const raw = rawPathname(rawUrl);
  if (!raw.startsWith('/')) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export function isApiPath(pathname) {
  return API_ROUTE_PATTERN.test(String(pathname || ''));
}

/** 返回外部面类别（report/agent/install-link/status-page/public/cc/mcp）或 null。 */
export function externalKindOfPathname(pathname) {
  const raw = String(pathname ?? '');
  // `/cc` 与 `/mcp` 只按原始 URL 严格字面识别：不 strip `/deck`，`/deck/mcp` 仍不是网关；
  // `/mcpfoo` 不命中（必须段边界）。
  if (raw === '/cc' || raw.startsWith('/cc/') || raw === '/ai' || raw.startsWith('/ai/')) {
    return 'cc';
  }
  if (raw === '/mcp' || raw.startsWith('/mcp/')) return 'mcp';
  const path = withoutDeckPrefix(raw);
  if (!path.startsWith('/')) return null;
  for (const [kind, prefix] of EXTERNAL_PREFIXES) {
    if (path === prefix || path.startsWith(`${prefix}/`)) return kind;
  }
  return null;
}

export function isExternalPath(pathname) {
  return externalKindOfPathname(pathname) !== null;
}

/**
 * 匹配显式 API 路由模板（`/:param` 段）。返回 { overlong }：
 * overlong 表示路径段超过 maxParamLength——静态 wildcard 会先兜住超长参数，
 * 使 find-my-way 的 onMaxParamLength 不可达，这里按同一语义补发 414。
 */
function matchRoute(routeUrl, pathname, maxParamLength) {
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
        let matched;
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
export function matchApiRoute(routeManifest, pathname, maxParamLength = MAX_PARAM_LENGTH) {
  const methods = new Set();
  let overlong = false;
  for (const route of routeManifest || []) {
    if (!API_ROUTE_PATTERN.test(route.url)) continue;
    const match = matchRoute(route.url, pathname, maxParamLength);
    if (!match) continue;
    if (match.overlong) overlong = true;
    for (const method of route.methods || []) methods.add(String(method).toUpperCase());
  }
  return { methods: [...methods].sort(), overlong };
}
