import { useCallback, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { AccessLogQuery } from '@/lib/contracts/generated';
import { toast } from '@/lib/toast';
import {
  ACCESS_RANGES,
  AUDIT_RANGES,
  LOG_TABS,
  rangeLabel,
  TRAFFIC_RANGES,
  type LogTab,
} from './logs-labels';
import { isAttributionErrorCategory, type AttributionErrorCategory } from './attribution-labels';

export type LogsPatch = Record<string, string | number | null | undefined>;

export interface LogsSearch {
  params: URLSearchParams;
  patch: (changes: LogsPatch, options?: { replace?: boolean }) => void;
}

/** 把变更应用到 URL 参数副本：null/undefined/空串删除，其余覆盖。 */
export function applyLogsPatch(params: URLSearchParams, changes: LogsPatch): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(changes)) {
    if (value === null || value === undefined || value === '') next.delete(key);
    else next.set(key, String(value));
  }
  return next;
}

export function useLogsSearch(): LogsSearch {
  const [params, setParams] = useSearchParams();
  const current = useRef(params);
  const applied = useRef(params.toString());

  useEffect(() => {
    current.current = params;
    applied.current = params.toString();
  }, [params]);

  const patch = useCallback(
    (changes: LogsPatch, options?: { replace?: boolean }) => {
      const next = applyLogsPatch(current.current, changes);
      const search = next.toString();
      // Radix 会在同一次点击里多次触发同值回调，重复写入会多压一条历史记录。
      if (search === applied.current) return;
      current.current = next;
      applied.current = search;
      setParams(next, { replace: options?.replace ?? false });
    },
    [setParams],
  );
  return { params, patch };
}

export function enumParam<T extends string>(
  params: URLSearchParams,
  key: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const raw = params.get(key);
  return raw && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

export function stringParam(params: URLSearchParams, key: string, fallback = ''): string {
  return params.get(key) ?? fallback;
}

export function pageParam(params: URLSearchParams, key = 'page'): number {
  const value = Math.floor(Number(params.get(key)));
  return Number.isFinite(value) && value >= 1 ? value : 1;
}

/** URL 里的正整数 id（如 accessKey）；缺失或非法一律视为未筛选。 */
export function positiveIntParam(params: URLSearchParams, key: string): number | null {
  const value = Number(params.get(key));
  return Number.isSafeInteger(value) && value >= 1 ? value : null;
}

export function pagePatch(page: number, key = 'page'): LogsPatch {
  return { [key]: page > 1 ? page : null };
}

export interface AccessAttributionFilters {
  errorCategory: 'all' | AttributionErrorCategory;
  retried: boolean;
  failover: boolean;
}

/** 归因筛选 URL 解析：非法/未知值忽略为默认，不回传后端。 */
export function attributionFilterParams(params: URLSearchParams): AccessAttributionFilters {
  const rawCategory = params.get('errorCategory');
  const errorCategory =
    rawCategory && isAttributionErrorCategory(rawCategory) ? rawCategory : 'all';
  return {
    errorCategory,
    retried: params.get('retried') === '1',
    failover: params.get('failover') === '1',
  };
}

/** 非法/非规范归因参数清理补丁（replace 用）；合法值不产生键。 */
export function attributionFilterCleanup(params: URLSearchParams): LogsPatch {
  const changes: LogsPatch = {};
  const rawCategory = params.get('errorCategory');
  if (rawCategory !== null && !isAttributionErrorCategory(rawCategory))
    changes.errorCategory = null;
  const rawRetried = params.get('retried');
  if (rawRetried !== null && rawRetried !== '1') changes.retried = null;
  const rawFailover = params.get('failover');
  if (rawFailover !== null && rawFailover !== '1') changes.failover = null;
  const rawOpen = params.get('openAttribution');
  if (rawOpen !== null && rawOpen !== '1') changes.openAttribution = null;
  return changes;
}

/** 仅 AI 类型附带归因筛选；未传 false。 */
export function accessAttributionQuery(
  params: URLSearchParams,
  kind: string,
): Pick<AccessLogQuery, 'errorCategory' | 'retried' | 'failover'> {
  if (kind !== 'ai') return {};
  const parsed = attributionFilterParams(params);
  const query: Pick<AccessLogQuery, 'errorCategory' | 'retried' | 'failover'> = {};
  if (parsed.errorCategory !== 'all') query.errorCategory = parsed.errorCategory;
  if (parsed.retried) query.retried = true;
  if (parsed.failover) query.failover = true;
  return query;
}

/** 范围回退/清理时一并移除密钥用量页码；无该参数时不额外写入键。 */
function rangeCleanupPatch(params: URLSearchParams): LogsPatch {
  const patch: LogsPatch = { range: null, page: null };
  if (params.has('keyPage')) patch.keyPage = null;
  return patch;
}

/** 离散筛选变化：回第 1 页并写入浏览历史。 */
export function filterPatch(changes: LogsPatch): LogsPatch {
  return { ...changes, page: null };
}

/** 当前 URL 对应的 tab；缺失按流量，非法值返回 null（由 LogsPage 归一）。 */
export function activeTabOf(params: URLSearchParams): LogTab | null {
  const raw = params.get('tab');
  if (raw === null || raw === '') return 'traffic';
  return (LOG_TABS as readonly string[]).includes(raw) ? (raw as LogTab) : null;
}

export interface TabRangeRule {
  accepted: readonly string[];
  fallback: string;
}

/** 各 tab 接受的共享 `range` 集合与默认值；null 表示不使用 `range`。 */
export const TAB_RANGE_RULES: Record<LogTab, TabRangeRule | null> = {
  traffic: { accepted: TRAFFIC_RANGES, fallback: '24h' },
  ai: { accepted: TRAFFIC_RANGES, fallback: '24h' },
  sampling: null,
  access: { accepted: ACCESS_RANGES, fallback: '7d' },
  audit: { accepted: AUDIT_RANGES, fallback: '7d' },
  notify: null,
};

export interface RangeToast {
  title: string;
  description?: string;
}

export interface RangeCleanup {
  /** 生效范围；采样/通知为 null。 */
  range: string | null;
  invalid: boolean;
  patch: LogsPatch | null;
}

export function tabRangeToast(tab: LogTab): RangeToast {
  if (tab === 'sampling') return { title: 'AI 采样使用独立的采样范围' };
  if (tab === 'notify') return { title: '通知记录固定查看最近 30 天，没有时间范围筛选' };
  const fallback = TAB_RANGE_RULES[tab]?.fallback ?? '';
  return { title: '该页签不支持原时间范围', description: `使用默认范围：${rangeLabel(fallback)}` };
}

export function notifyRangeToast(notice: RangeToast): void {
  if (notice.description) toast.info(notice.title, notice.description);
  else toast.info(notice.title);
}

/** 直接加载时解析共享 `range`：不支持/非法值回退并给出清理补丁。 */
export function rangeCleanupForTab(tab: LogTab, params: URLSearchParams): RangeCleanup {
  const rule = TAB_RANGE_RULES[tab];
  const raw = params.get('range');
  if (!rule) {
    if (!params.has('range')) return { range: null, invalid: false, patch: null };
    return { range: null, invalid: true, patch: rangeCleanupPatch(params) };
  }
  if (raw === null) return { range: rule.fallback, invalid: false, patch: null };
  if (rule.accepted.includes(raw)) return { range: raw, invalid: false, patch: null };
  return { range: rule.fallback, invalid: true, patch: rangeCleanupPatch(params) };
}

export interface TabSwitchPlan {
  patch: LogsPatch;
  toast: RangeToast | null;
}

/** 切换 tab：单次 patch；移除共享 page 与密钥用量页码，按目标白名单保留或清理 `range`。 */
export function tabSwitchPatch(params: URLSearchParams, target: LogTab): TabSwitchPlan {
  const patch: LogsPatch = { tab: target === 'traffic' ? null : target, page: null };
  if (params.has('keyPage')) patch.keyPage = null;
  const rule = TAB_RANGE_RULES[target];
  if (!rule) {
    if (!params.has('range')) return { patch, toast: null };
    patch.range = null;
    return { patch, toast: tabRangeToast(target) };
  }
  const raw = params.get('range');
  if (raw !== null && !rule.accepted.includes(raw)) {
    patch.range = null;
    return { patch, toast: tabRangeToast(target) };
  }
  return { patch, toast: null };
}

export interface TabRangeCleanup extends RangeCleanup {
  owned: boolean;
}

/** tab 内直接加载清理：仅处理属于当前 tab 的 URL，以 replace 移除非法/不支持的 `range` 与共享 `page`。 */
export function useTabRangeCleanup(
  tab: LogTab,
  params: URLSearchParams,
  patch: LogsSearch['patch'],
): TabRangeCleanup {
  const owned = activeTabOf(params) === tab;
  const rawResult = rangeCleanupForTab(tab, params);
  const result: TabRangeCleanup = owned
    ? { ...rawResult, owned }
    : { range: TAB_RANGE_RULES[tab]?.fallback ?? null, invalid: false, patch: null, owned };
  const cleaned = useRef('');
  useEffect(() => {
    if (!result.invalid) {
      cleaned.current = '';
      return;
    }
    const key = `${tab}:${params.toString()}`;
    if (cleaned.current === key) return;
    cleaned.current = key;
    patch({ range: null, page: null }, { replace: true });
    notifyRangeToast(tabRangeToast(tab));
  }, [result.invalid, tab, params, patch]);
  return result;
}
