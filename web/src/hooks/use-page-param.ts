import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';

/** 解析 URL page：1 起始正整数；1 缺省省写；非法值返回 1 且 canonical=false。 */
export function readPageValue(raw: string | null): { page: number; canonical: boolean } {
  if (raw === null || raw === '') return { page: 1, canonical: true };
  if (!/^[1-9][0-9]{0,6}$/.test(raw)) return { page: 1, canonical: false };
  const page = Number(raw);
  if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000) {
    return { page: 1, canonical: false };
  }
  return { page, canonical: true };
}

export function readPageParam(params: URLSearchParams): { page: number; canonical: boolean } {
  return readPageValue(params.get('page'));
}

/** 写入 page：<=1 删除参数；返回新 URLSearchParams。 */
export function withPageParam(params: URLSearchParams, page: number): URLSearchParams {
  const next = new URLSearchParams(params);
  const value = Math.trunc(Number(page));
  if (!Number.isFinite(value) || value <= 1) next.delete('page');
  else next.set('page', String(value));
  return next;
}

export function withoutPageParam(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete('page');
  return next;
}

/** 统一 URL page 参数：翻页 push，非法值 replace 清理；筛选变化用 resetPage 回第 1 页。 */
export function usePageParam() {
  const [params, setParams] = useSearchParams();
  const { page, canonical } = readPageParam(params);
  useEffect(() => {
    if (!canonical) setParams(withoutPageParam(params), { replace: true });
  }, [canonical, params, setParams]);
  const setPage = (next: number) => {
    const base = canonical ? params : withoutPageParam(params);
    setParams(withPageParam(base, next), { replace: false });
  };
  const replacePage = (next: number) => {
    setParams(withPageParam(params, next), { replace: true });
  };
  return { page, setPage, replacePage };
}
