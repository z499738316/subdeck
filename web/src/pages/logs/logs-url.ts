import { useCallback, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';

export type LogsPatch = Record<string, string | number | null | undefined>;

export interface LogsSearch {
  params: URLSearchParams;
  patch: (changes: LogsPatch, options?: { replace?: boolean }) => void;
}

export function useLogsSearch(): LogsSearch {
  const [params, setParams] = useSearchParams();
  const applied = useRef(params.toString());

  useEffect(() => {
    applied.current = params.toString();
  }, [params]);

  const patch = useCallback(
    (changes: LogsPatch, options?: { replace?: boolean }) => {
      const next = new URLSearchParams(params);
      for (const [key, value] of Object.entries(changes)) {
        if (value === null || value === undefined || value === '') next.delete(key);
        else next.set(key, String(value));
      }
      const search = next.toString();
      // Radix 会在同一次点击里多次触发同值回调，重复写入会多压一条历史记录。
      if (search === applied.current) return;
      applied.current = search;
      setParams(next, { replace: options?.replace ?? false });
    },
    [params, setParams],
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

/** 离散筛选变化：回第 1 页并写入浏览历史。 */
export function filterPatch(changes: LogsPatch): LogsPatch {
  return { ...changes, page: null };
}
