import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';

export type UrlParamOptions = {
  replace?: boolean;
};

/** 枚举型 URL 参数：非法值静默 canonical 回默认值（replace，不写历史）。 */
export function useEnumParam<T extends string>(
  key: string,
  allowed: readonly T[],
  fallback: T,
  options: UrlParamOptions = {},
): [T, (value: T) => void] {
  const [params, setParams] = useSearchParams();
  const raw = params.get(key);
  const value = (raw && allowed.includes(raw as T) ? raw : fallback) as T;

  useEffect(() => {
    if (raw !== null && raw !== '' && !allowed.includes(raw as T)) {
      const next = new URLSearchParams(params);
      next.delete(key);
      setParams(next, { replace: true });
    }
  }, [allowed, key, params, raw, setParams]);

  const setValue = (next: T) => {
    const search = new URLSearchParams(params);
    if (next === fallback) search.delete(key);
    else search.set(key, next);
    setParams(search, { replace: options.replace ?? false });
  };

  return [value, setValue];
}

export function useStringParam(
  key: string,
  fallback = '',
  options: UrlParamOptions = {},
): [string, (value: string) => void] {
  const [params, setParams] = useSearchParams();
  const value = params.get(key) ?? fallback;

  const setValue = (next: string) => {
    const search = new URLSearchParams(params);
    if (next === fallback || next === '') search.delete(key);
    else search.set(key, next);
    setParams(search, { replace: options.replace ?? false });
  };

  return [value, setValue];
}

export function useNumberParam(
  key: string,
  fallback: number,
  options: UrlParamOptions & { min?: number; max?: number } = {},
): [number, (value: number) => void] {
  const [params, setParams] = useSearchParams();
  const raw = Number(params.get(key));
  const min = options.min ?? 1;
  const max = options.max ?? Number.MAX_SAFE_INTEGER;
  const value = Number.isFinite(raw) && raw >= min && raw <= max ? Math.floor(raw) : fallback;

  const setValue = (next: number) => {
    const search = new URLSearchParams(params);
    const clamped = Math.min(max, Math.max(min, Math.floor(next)));
    if (clamped === fallback) search.delete(key);
    else search.set(key, String(clamped));
    setParams(search, { replace: options.replace ?? false });
  };

  return [value, setValue];
}
