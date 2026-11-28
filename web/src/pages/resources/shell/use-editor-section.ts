import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

/**
 * 编辑器分区状态：URL `?tab=` 是事实源，dirty 时内存优先（避免触发未保存离开守卫）。
 * 未知值/单分区回退 fallback，并在干净状态把 URL 收敛为无 `tab` 或当前分区。
 */
export function useEditorSection(
  sectionIds: readonly string[],
  fallback: string,
  dirty: boolean,
): [string, (id: string) => void] {
  const [searchParams, setSearchParams] = useSearchParams();
  const [active, setActive] = useState(() => {
    const fromUrl = searchParams.get('tab');
    return fromUrl && sectionIds.includes(fromUrl) ? fromUrl : fallback;
  });
  const latest = useRef(searchParams);
  latest.current = searchParams;
  useEffect(() => {
    if (dirty) return;
    const current = latest.current.get('tab');
    const shouldWrite = sectionIds.length > 1 && active !== fallback;
    if (shouldWrite ? current === active : current === null) return;
    const next = new URLSearchParams(latest.current);
    if (shouldWrite) next.set('tab', active);
    else next.delete('tab');
    setSearchParams(next, { replace: true });
  }, [active, dirty, fallback, sectionIds, setSearchParams]);
  const change = useCallback(
    (id: string) => {
      if (sectionIds.includes(id)) setActive(id);
    },
    [sectionIds],
  );
  return [active, change];
}
