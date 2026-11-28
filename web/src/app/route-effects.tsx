import { useEffect, useRef, useState, type RefObject } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { secretVault } from '@/lib/secret-vault';
import { currentPageLabel } from './navigation';
import { syncShellTab } from './shell-store';

const scrollPositions = new Map<string, number>();
const SCROLL_CACHE_LIMIT = 20;

function routeKey(pathname: string, search: string, hash: string): string {
  return `${pathname}${search}${hash}`;
}

function saveScroll(key: string, value: number) {
  scrollPositions.delete(key);
  scrollPositions.set(key, value);
  while (scrollPositions.size > SCROLL_CACHE_LIMIT) {
    const oldest = scrollPositions.keys().next().value;
    if (oldest === undefined) break;
    scrollPositions.delete(oldest);
  }
}

function restoreScroll(key: string, navigationType: string) {
  if (navigationType === 'POP') {
    const saved = scrollPositions.get(key);
    window.scrollTo(0, saved ?? 0);
    return;
  }
  window.scrollTo(0, 0);
}

export function RouteEffects({ mainRef }: { mainRef: RefObject<HTMLElement | null> }) {
  const location = useLocation();
  const navigationType = useNavigationType();
  const previousKey = useRef<string | null>(null);
  const previousPathname = useRef<string | null>(null);
  const [progressKey, setProgressKey] = useState<string | null>(null);

  // 离开当前页面（pathname 变化或壳卸载）即清空内存密钥；查询参数变化不算离开。
  useEffect(() => () => secretVault.clear(), [location.pathname]);

  useEffect(() => {
    const key = routeKey(location.pathname, location.search, location.hash);
    if (previousKey.current !== null) saveScroll(previousKey.current, window.scrollY);
    restoreScroll(key, navigationType);
    // 仅页面切换时把焦点移到 main；?tab= 等查询参数更新不抢焦点（K-04）。
    const pathnameChanged =
      previousPathname.current !== null && previousPathname.current !== location.pathname;
    if (pathnameChanged) mainRef.current?.focus({ preventScroll: true });
    previousPathname.current = location.pathname;
    previousKey.current = key;

    const label = currentPageLabel(location.pathname);
    document.title = `${label} · 订阅控制台`;
    syncShellTab(location.pathname, location.search, label);
    setProgressKey(location.key);
    const timer = window.setTimeout(() => setProgressKey(null), 400);
    return () => window.clearTimeout(timer);
  }, [location.pathname, location.search, location.hash, location.key, navigationType, mainRef]);

  return progressKey ? (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-x-0 top-0 z-[var(--z-tooltip)] h-0.5 overflow-hidden"
    >
      <div key={progressKey} className="sd-route-progress h-full w-1/3 bg-accent" />
    </div>
  ) : null;
}
