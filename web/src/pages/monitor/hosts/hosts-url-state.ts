import { useCallback, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { readPageValue } from '@/hooks/use-page-param';
import type { HostStatus } from '../monitor-types';
import { HOST_EXPIRY_FILTERS, type HostExpiryFilter, type HostSort } from './hosts-model';

/** 主机 tab 的 URL 状态：q/group/status/tag/expiry/sort/page；非法值 canonical 回默认。 */

export const HOST_STATUS_VALUES: readonly HostStatus[] = ['online', 'offline', 'pending'];
export const HOST_SORT_VALUES: readonly HostSort[] = ['name', 'cpu', 'memory', 'lastReport'];
export const HOST_TAG_MAX_LENGTH = 16;

export interface HostsUrlState {
  q: string;
  group: string;
  status: HostStatus | '';
  tag: string;
  expiry: HostExpiryFilter;
  sort: HostSort | '';
  page: number;
}

const EMPTY_STATE: HostsUrlState = {
  q: '',
  group: '',
  status: '',
  tag: '',
  expiry: '',
  sort: '',
  page: 1,
};

const FILTER_KEYS = ['q', 'group', 'status', 'tag', 'expiry', 'sort'] as const;

export function isHostStatus(value: string | null): value is HostStatus {
  return Boolean(value && (HOST_STATUS_VALUES as readonly string[]).includes(value));
}

export function isHostSort(value: string | null): value is HostSort {
  return Boolean(value && (HOST_SORT_VALUES as readonly string[]).includes(value));
}

export function isHostExpiry(value: string | null): value is Exclude<HostExpiryFilter, ''> {
  return Boolean(value && (HOST_EXPIRY_FILTERS as readonly string[]).includes(value));
}

function isHostTag(value: string): boolean {
  if (!value) return false;
  if ([...value].length > HOST_TAG_MAX_LENGTH) return false;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return false;
  }
  return true;
}

function readHostsTag(params: URLSearchParams): { tag: string; dirty: boolean } {
  const raw = params.get('tag');
  if (raw === null) return { tag: '', dirty: false };
  const tag = raw.trim();
  if (!isHostTag(tag)) return { tag: '', dirty: true };
  return { tag, dirty: tag !== raw };
}

function readHostsExpiry(params: URLSearchParams): { expiry: HostExpiryFilter; dirty: boolean } {
  const raw = params.get('expiry');
  if (raw === null) return { expiry: '', dirty: false };
  return isHostExpiry(raw) ? { expiry: raw, dirty: false } : { expiry: '', dirty: true };
}

function readHostsPage(raw: string | null): { page: number; dirty: boolean } {
  if (raw === null) return { page: 1, dirty: false };
  const read = readPageValue(raw);
  if (!read.canonical) return { page: 1, dirty: true };
  return { page: read.page, dirty: raw === '' || read.page === 1 };
}

/** 读取 URL；非法值 canonical=true（需要 replace 清理），state 已回退到默认。 */
export function readHostsUrlState(params: URLSearchParams): {
  state: HostsUrlState;
  canonical: boolean;
} {
  const rawStatus = params.get('status');
  const rawSort = params.get('sort');
  const tag = readHostsTag(params);
  const expiry = readHostsExpiry(params);
  const page = readHostsPage(params.get('page'));
  const canonical =
    (rawStatus !== null && rawStatus !== '' && !isHostStatus(rawStatus)) ||
    (rawSort !== null && rawSort !== '' && !isHostSort(rawSort)) ||
    tag.dirty ||
    expiry.dirty ||
    page.dirty;
  return {
    state: {
      q: params.get('q') ?? '',
      group: params.get('group') ?? '',
      status: isHostStatus(rawStatus) ? rawStatus : '',
      tag: tag.tag,
      expiry: expiry.expiry,
      sort: isHostSort(rawSort) ? rawSort : '',
      page: page.page,
    },
    canonical,
  };
}

function setOrDelete(params: URLSearchParams, key: string, value: string): void {
  if (value) params.set(key, value);
  else params.delete(key);
}

function cleanTag(raw: string): string {
  const tag = raw.trim();
  return isHostTag(tag) ? tag : '';
}

function pageParamText(page: number | undefined): string {
  const value = Math.trunc(Number(page));
  if (!Number.isFinite(value) || value <= 1 || value > 1_000_000) return '';
  return String(value);
}

function touchesFilterOrSort(patch: Partial<HostsUrlState>): boolean {
  return FILTER_KEYS.some((key) => key in patch);
}

export function writeHostsUrlState(
  params: URLSearchParams,
  patch: Partial<HostsUrlState>,
): URLSearchParams {
  const next = new URLSearchParams(params);
  if ('q' in patch) setOrDelete(next, 'q', patch.q?.trim() ?? '');
  if ('group' in patch) setOrDelete(next, 'group', patch.group ?? '');
  if ('status' in patch) setOrDelete(next, 'status', patch.status ?? '');
  if ('sort' in patch) setOrDelete(next, 'sort', patch.sort ?? '');
  if ('tag' in patch) setOrDelete(next, 'tag', cleanTag(patch.tag ?? ''));
  if ('expiry' in patch) {
    const expiry = patch.expiry ?? '';
    setOrDelete(next, 'expiry', isHostExpiry(expiry) ? expiry : '');
  }
  if ('page' in patch) setOrDelete(next, 'page', pageParamText(patch.page));
  else if (touchesFilterOrSort(patch)) next.delete('page');
  return next;
}

/** 清除筛选：移除 q/group/status/tag/expiry/page，保留 sort 与无关参数。 */
export function clearHostsFilters(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete('q');
  next.delete('group');
  next.delete('status');
  next.delete('tag');
  next.delete('expiry');
  next.delete('page');
  return next;
}

export function hasHostFilters(
  state: Partial<Pick<HostsUrlState, 'q' | 'group' | 'status' | 'tag' | 'expiry'>>,
): boolean {
  return Boolean(
    state.q?.trim() || state.group || state.status || state.tag?.trim() || state.expiry,
  );
}

/** 清理非法 status/sort/tag/expiry/page，保留无关参数。 */
export function canonicalHostsParams(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  const rawStatus = next.get('status');
  if (rawStatus !== null && rawStatus !== '' && !isHostStatus(rawStatus)) next.delete('status');
  const rawSort = next.get('sort');
  if (rawSort !== null && rawSort !== '' && !isHostSort(rawSort)) next.delete('sort');
  const rawTag = next.get('tag');
  if (rawTag !== null) {
    const tag = cleanTag(rawTag);
    if (!tag) next.delete('tag');
    else if (tag !== rawTag) next.set('tag', tag);
  }
  const rawExpiry = next.get('expiry');
  if (rawExpiry !== null && !isHostExpiry(rawExpiry)) next.delete('expiry');
  const rawPage = next.get('page');
  if (rawPage !== null && readHostsPage(rawPage).dirty) next.delete('page');
  return next;
}

export function useHostsUrlState() {
  const [params, setParams] = useSearchParams();
  const { state, canonical } = readHostsUrlState(params);

  useEffect(() => {
    if (canonical) setParams(canonicalHostsParams(params), { replace: true });
  }, [canonical, params, setParams]);

  const base = canonical ? canonicalHostsParams(params) : params;
  const update = (patch: Partial<HostsUrlState>, replace: boolean) =>
    setParams(writeHostsUrlState(base, patch), { replace });
  const push = (patch: Partial<HostsUrlState>) => update(patch, false);
  const replace = useCallback(
    (patch: Partial<HostsUrlState>) => {
      const current = canonical ? canonicalHostsParams(params) : params;
      setParams(writeHostsUrlState(current, patch), { replace: true });
    },
    [canonical, params, setParams],
  );
  const setPage = (page: number) => {
    const next = new URLSearchParams(base);
    const text = pageParamText(page);
    if (text) next.set('page', text);
    else next.delete('page');
    setParams(next, { replace: false });
  };
  return {
    state,
    setQuery: (q: string) => setParams(writeHostsUrlState(base, { q }), { replace: true }),
    setGroup: (group: string) => push({ group }),
    setStatus: (status: HostStatus | '') => push({ status }),
    setTag: (tag: string) => push({ tag }),
    setExpiry: (expiry: HostExpiryFilter) => push({ expiry }),
    setSort: (sort: HostSort | '') => push({ sort }),
    setPage,
    clearFilters: () => setParams(clearHostsFilters(base), { replace: false }),
    replace,
  };
}

export const HOSTS_URL_DEFAULTS = EMPTY_STATE;
