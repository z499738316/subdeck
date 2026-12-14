import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { HostStatus } from '../monitor-types';
import type { HostSort } from './hosts-model';

/** 主机 tab 的 URL 状态（02-ui §5.2）：q/group/status/sort；非法枚举 canonical 回默认。 */

export const HOST_STATUS_VALUES: readonly HostStatus[] = ['online', 'offline', 'pending'];
export const HOST_SORT_VALUES: readonly HostSort[] = ['name', 'cpu', 'memory', 'lastReport'];

export interface HostsUrlState {
  q: string;
  group: string;
  status: HostStatus | '';
  sort: HostSort | '';
}

const EMPTY_STATE: HostsUrlState = { q: '', group: '', status: '', sort: '' };

export function isHostStatus(value: string | null): value is HostStatus {
  return Boolean(value && (HOST_STATUS_VALUES as readonly string[]).includes(value));
}

export function isHostSort(value: string | null): value is HostSort {
  return Boolean(value && (HOST_SORT_VALUES as readonly string[]).includes(value));
}

/** 读取 URL；raw 枚举非法时 canonical=true，调用方用 replace 清理。 */
export function readHostsUrlState(params: URLSearchParams): {
  state: HostsUrlState;
  canonical: boolean;
} {
  const rawStatus = params.get('status');
  const rawSort = params.get('sort');
  const canonical =
    (rawStatus !== null && rawStatus !== '' && !isHostStatus(rawStatus)) ||
    (rawSort !== null && rawSort !== '' && !isHostSort(rawSort));
  return {
    state: {
      q: params.get('q') ?? '',
      group: params.get('group') ?? '',
      status: isHostStatus(rawStatus) ? rawStatus : '',
      sort: isHostSort(rawSort) ? rawSort : '',
    },
    canonical,
  };
}

export function writeHostsUrlState(
  params: URLSearchParams,
  patch: Partial<HostsUrlState>,
): URLSearchParams {
  const next = new URLSearchParams(params);
  if ('q' in patch) {
    const q = patch.q?.trim() ?? '';
    if (q) next.set('q', q);
    else next.delete('q');
  }
  if ('group' in patch) {
    const group = patch.group ?? '';
    if (group) next.set('group', group);
    else next.delete('group');
  }
  if ('status' in patch) {
    const status = patch.status ?? '';
    if (status) next.set('status', status);
    else next.delete('status');
  }
  if ('sort' in patch) {
    const sort = patch.sort ?? '';
    if (sort) next.set('sort', sort);
    else next.delete('sort');
  }
  return next;
}

/** 清除筛选：移除 q/group/status，保留 sort。 */
export function clearHostsFilters(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete('q');
  next.delete('group');
  next.delete('status');
  return next;
}

export function hasHostFilters(state: Pick<HostsUrlState, 'q' | 'group' | 'status'>): boolean {
  return Boolean(state.q.trim() || state.group || state.status);
}

export function canonicalHostsParams(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  const rawStatus = next.get('status');
  const rawSort = next.get('sort');
  if (rawStatus !== null && rawStatus !== '' && !isHostStatus(rawStatus)) next.delete('status');
  if (rawSort !== null && rawSort !== '' && !isHostSort(rawSort)) next.delete('sort');
  return next;
}

export function useHostsUrlState() {
  const [params, setParams] = useSearchParams();
  const { state, canonical } = readHostsUrlState(params);

  useEffect(() => {
    if (canonical) setParams(canonicalHostsParams(params), { replace: true });
  }, [canonical, params, setParams]);

  const setQuery = (q: string) => {
    const base = canonical ? canonicalHostsParams(params) : params;
    setParams(writeHostsUrlState(base, { q }), { replace: true });
  };
  const push = (patch: Partial<HostsUrlState>) => {
    const base = canonical ? canonicalHostsParams(params) : params;
    setParams(writeHostsUrlState(base, patch), { replace: false });
  };
  const clearFilters = () => {
    setParams(clearHostsFilters(params), { replace: false });
  };
  const replace = (patch: Partial<HostsUrlState>) => {
    setParams(writeHostsUrlState(params, patch), { replace: true });
  };

  return {
    state,
    setQuery,
    setGroup: (group: string) => push({ group }),
    setStatus: (status: HostStatus | '') => push({ status }),
    setSort: (sort: HostSort | '') => push({ sort }),
    clearFilters,
    replace,
  };
}

export const HOSTS_URL_DEFAULTS = EMPTY_STATE;
