import { useLocation, useNavigate } from 'react-router-dom';
import type { NavigateOptions } from 'react-router-dom';

export interface ListOrigin {
  pathname: string;
  search: string;
}

/** 列表路由白名单：只有这些页面可以作为编辑页返回的来路。 */
const LIST_PATHNAMES = new Set([
  '/',
  '/rules',
  '/tvbox',
  '/booksources',
  '/opml',
  '/generic',
  '/ai-models',
  '/subscriptions',
  '/aggregates',
]);
const RULE_TYPES = new Set(['proxy', 'replace', 'toc']);
const AGGREGATE_KINDS = new Set(['profile', 'mcp']);
/** 禁止把 URL query 当返回来源（R1）。 */
const FORBIDDEN_SEARCH_KEYS = ['from', 'redirect', 'next'];

function isSafePathname(pathname: string): boolean {
  return (
    pathname.length > 0 &&
    pathname.startsWith('/') &&
    !pathname.startsWith('//') &&
    !pathname.includes('\\') &&
    !pathname.includes(':') &&
    !pathname.includes('//')
  );
}

function ruleTypeOf(pathname: string): string | null {
  const match = /^\/rules\/([a-z]+)$/.exec(pathname);
  return match ? match[1] : null;
}

function aggregateKindOf(search: string): string | null {
  return new URLSearchParams(search).get('kind');
}

/**
 * 校验 location.state.from：必须是 { pathname, search } 且精确命中列表路由白名单。
 * 其他一切（//evil、/\evil、javascript:、/r/1、/login、非对象、带 from= 的 query）
 * 一律当作「无来路」，走静态 fallback，不参与导航。
 */
export function readListOrigin(state: unknown): ListOrigin | null {
  if (!state || typeof state !== 'object') return null;
  const raw = (state as { from?: unknown }).from;
  if (!raw || typeof raw !== 'object') return null;
  const pathname = (raw as { pathname?: unknown }).pathname;
  const search = (raw as { search?: unknown }).search;
  if (typeof pathname !== 'string' || typeof search !== 'string') return null;
  if (!isSafePathname(pathname)) return null;
  const params = new URLSearchParams(search);
  if (FORBIDDEN_SEARCH_KEYS.some((key) => params.has(key))) return null;

  if (LIST_PATHNAMES.has(pathname)) {
    if (pathname === '/aggregates') {
      const kind = aggregateKindOf(search);
      return kind && AGGREGATE_KINDS.has(kind) ? { pathname, search } : null;
    }
    return { pathname, search };
  }
  const ruleType = ruleTypeOf(pathname);
  return ruleType && RULE_TYPES.has(ruleType) ? { pathname, search } : null;
}

/**
 * 编辑页返回（02-ui §4.3）：
 * - 有合法来路：navigate(-1)（POP，RouteEffects 按列表 URL 恢复滚动位置）；
 * - 无来路：navigate(fallback, { replace: true }) 回所属类型页顶部。
 * 返回是路由变更，由 useDirtyGuard 的 useBlocker 先拦截，这里不碰 dirty/resetLocal。
 */
export function useEditorBack(fallback: string) {
  const navigate = useNavigate();
  const location = useLocation();
  const origin = readListOrigin(location.state);
  const hasOrigin = origin !== null;
  const go = (options?: NavigateOptions) => {
    if (hasOrigin) navigate(-1);
    else navigate(fallback, { replace: true, ...options });
  };
  return { go, hasOrigin, origin };
}
