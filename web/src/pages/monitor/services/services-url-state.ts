import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { MonitorStatus } from '../monitor-types';
import type { MonitorSort } from './services-model';
import { MONITOR_SORTS } from './services-model';

/** 服务 tab URL 状态：q / group / status / sort（02-ui §6.4）。 */

export interface ServicesFilters {
  q: string;
  group: string;
  status: MonitorStatus | '';
  sort: MonitorSort;
}

export type ServicesPatch = Record<string, string | null | undefined>;

const STATUS_VALUES: readonly MonitorStatus[] = ['up', 'down', 'pending', 'paused', 'unsupported'];

export function parseServicesFilters(params: URLSearchParams): ServicesFilters {
  const statusRaw = params.get('status') ?? '';
  const status = (STATUS_VALUES as readonly string[]).includes(statusRaw)
    ? (statusRaw as MonitorStatus)
    : '';
  const sortRaw = params.get('sort') ?? '';
  const sort =
    (MONITOR_SORTS as readonly string[]).includes(sortRaw) && sortRaw !== 'default'
      ? (sortRaw as MonitorSort)
      : 'default';
  return {
    q: params.get('q') ?? '',
    group: params.get('group') ?? '',
    status,
    sort,
  };
}

/** 非法 status/sort 静默归一：返回需要 replace 的补丁；已合法返回 null。 */
export function canonicalServicesPatch(params: URLSearchParams): ServicesPatch | null {
  const statusRaw = params.get('status');
  const sortRaw = params.get('sort');
  const patch: ServicesPatch = {};
  if (statusRaw !== null && !(STATUS_VALUES as readonly string[]).includes(statusRaw)) {
    patch.status = null;
  }
  if (
    sortRaw !== null &&
    (!(MONITOR_SORTS as readonly string[]).includes(sortRaw) || sortRaw === 'default')
  ) {
    patch.sort = null;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

export function buildServicesSearch(
  params: URLSearchParams,
  changes: ServicesPatch,
): { search: string; changed: boolean } {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(changes)) {
    if (value === null || value === undefined || value === '') next.delete(key);
    else next.set(key, value);
  }
  const search = next.toString();
  return { search, changed: search !== params.toString() };
}

/** 清除筛选：移除 q/group/status，保留 sort。 */
export function clearFiltersPatch(): ServicesPatch {
  return { q: null, group: null, status: null };
}

/** 搜索输入：去首尾空格，只走 replace，避免每个字符压一条历史。 */
export function queryPatch(value: string): ServicesPatch {
  const trimmed = value.trim();
  return { q: trimmed || null };
}

export interface ServicesSearch {
  filters: ServicesFilters;
  patch: (changes: ServicesPatch, options?: { replace?: boolean }) => void;
  clearFilters: () => void;
}

export function useServicesSearch(): ServicesSearch {
  const [params, setParams] = useSearchParams();
  const applied = useRef(params.toString());

  useEffect(() => {
    applied.current = params.toString();
  }, [params]);

  const patch = useCallback(
    (changes: ServicesPatch, options?: { replace?: boolean }) => {
      const next = buildServicesSearch(params, changes);
      // 同一值重复回调不压历史。
      if (!next.changed || next.search === applied.current) return;
      applied.current = next.search;
      setParams(new URLSearchParams(next.search), { replace: options?.replace ?? false });
    },
    [params, setParams],
  );

  useEffect(() => {
    const canonical = canonicalServicesPatch(params);
    if (canonical) patch(canonical, { replace: true });
  }, [params, patch]);

  const filters = useMemo(() => parseServicesFilters(params), [params]);
  const clearFilters = useCallback(() => patch(clearFiltersPatch()), [patch]);

  return { filters, patch, clearFilters };
}
