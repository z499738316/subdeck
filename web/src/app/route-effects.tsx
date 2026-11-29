import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { secretVault } from '@/lib/secret-vault';
import { currentPageLabel } from './navigation';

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

/**
 * 持续记录最近一次框内滚动位置。路由切换时新页面可能先变短并夹住 scrollTop，
 * 因此在 DOM 更新后不能重新读取；内容变短（scrollHeight 缩小）导致的回退不是用户滚动，
 * 忽略它，避免离开长页时丢失滚动位置。
 */
function useTrackScrollPosition(
  scrollRef: RefObject<HTMLDivElement | null>,
  lastScrollTop: RefObject<number>,
  lastScrollHeight: RefObject<number>,
): void {
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const onScroll = () => {
      const top = scroller.scrollTop;
      const height = scroller.scrollHeight;
      const clampedByShrink = height < lastScrollHeight.current - 1 && top < lastScrollTop.current;
      if (!clampedByShrink) lastScrollTop.current = top;
      lastScrollHeight.current = height;
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [scrollRef, lastScrollTop, lastScrollHeight]);
}

/**
 * PUSH/REPLACE 回框顶；POP 恢复该 key 上次位置。POP 首帧内容可能仍在加载、
 * 高度不足导致 scrollTop 被夹；下一帧内容就绪后单次重试（不循环、不抢焦点、不平滑）。
 */
function applyScrollTarget(
  scrollRef: RefObject<HTMLDivElement | null>,
  navigationType: string,
  key: string,
  lastScrollTop: RefObject<number>,
  lastScrollHeight: RefObject<number>,
): void {
  const target = navigationType === 'POP' ? (scrollPositions.get(key) ?? 0) : 0;
  const scroller = scrollRef.current;
  if (scroller) scroller.scrollTop = target;
  lastScrollTop.current = target;
  lastScrollHeight.current = scroller?.scrollHeight ?? 0;
  if (navigationType === 'POP' && target > 0) {
    requestAnimationFrame(() => {
      const node = scrollRef.current;
      if (node && node.scrollTop < target) node.scrollTop = target;
    });
  }
}

/**
 * 2.6.3 固定内容框：滚动位置来源从 `window.scrollY` 改为框内唯一滚动容器
 * `scrollRef.current.scrollTop`；缓存 key、20 条上限与 POP 恢复语义不变。
 */
export function RouteEffects({
  mainRef,
  scrollRef,
}: {
  mainRef: RefObject<HTMLElement | null>;
  scrollRef: RefObject<HTMLDivElement | null>;
}) {
  const location = useLocation();
  const navigationType = useNavigationType();
  const previousKey = useRef<string | null>(null);
  const previousPathname = useRef<string | null>(null);
  const lastScrollTop = useRef(0);
  const lastScrollHeight = useRef(0);
  const [progressKey, setProgressKey] = useState<string | null>(null);

  useTrackScrollPosition(scrollRef, lastScrollTop, lastScrollHeight);

  // 离开当前页面（pathname 变化或壳卸载）即清空内存密钥；查询参数变化不算离开。
  useEffect(() => () => secretVault.clear(), [location.pathname]);

  useLayoutEffect(() => {
    const key = routeKey(location.pathname, location.search, location.hash);
    // 离开当前 key：取滚动监听记录与当前 scrollTop 的较大值（新页面更短时 DOM 已被夹小）。
    if (previousKey.current !== null) {
      const current = scrollRef.current?.scrollTop ?? 0;
      saveScroll(previousKey.current, Math.max(lastScrollTop.current, current));
    }
    applyScrollTarget(scrollRef, navigationType, key, lastScrollTop, lastScrollHeight);
    // 仅页面切换时把焦点移到 main；?tab= 等查询参数更新不抢焦点（K-04）。
    const pathnameChanged =
      previousPathname.current !== null && previousPathname.current !== location.pathname;
    if (pathnameChanged) mainRef.current?.focus({ preventScroll: true });
    previousPathname.current = location.pathname;
    previousKey.current = key;

    const label = currentPageLabel(location.pathname);
    document.title = `${label} · subdeck`;
    setProgressKey(location.key);
    const timer = window.setTimeout(() => setProgressKey(null), 400);
    return () => window.clearTimeout(timer);
  }, [
    location.pathname,
    location.search,
    location.hash,
    location.key,
    navigationType,
    mainRef,
    scrollRef,
  ]);

  return progressKey ? (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-x-0 top-0 z-[var(--z-tooltip)] h-0.5 overflow-hidden"
    >
      <div key={progressKey} className="sd-route-progress h-full w-1/3 bg-accent" />
    </div>
  ) : null;
}
