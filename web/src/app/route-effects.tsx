import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { currentPageLabel } from './navigation';
import { usePluginPageLabel } from './plugin-page-label';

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
interface ScrollState {
  top: number;
  height: number;
  restoreFrame: number | null;
}

function cancelRestoreFrame(state: ScrollState): void {
  if (state.restoreFrame !== null) {
    cancelAnimationFrame(state.restoreFrame);
    state.restoreFrame = null;
  }
}

function useTrackScrollPosition(
  scrollRef: RefObject<HTMLDivElement | null>,
  state: ScrollState,
): void {
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const onScroll = () => {
      const top = scroller.scrollTop;
      const height = scroller.scrollHeight;
      const clampedByShrink = height < state.height - 1 && top < state.top;
      if (!clampedByShrink) state.top = top;
      state.height = height;
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      cancelRestoreFrame(state);
    };
  }, [scrollRef, state]);
}

/**
 * PUSH/REPLACE 回框顶；POP 恢复该 key 上次位置。POP 首帧内容可能仍在加载、
 * 高度不足导致 scrollTop 被夹；下一帧内容就绪后单次重试（不循环、不抢焦点、不平滑）。
 */
function applyScrollTarget(
  scrollRef: RefObject<HTMLDivElement | null>,
  navigationType: string,
  key: string,
  state: ScrollState,
): void {
  cancelRestoreFrame(state);
  const target = navigationType === 'POP' ? (scrollPositions.get(key) ?? 0) : 0;
  const scroller = scrollRef.current;
  if (scroller) scroller.scrollTop = target;
  state.top = target;
  state.height = scroller?.scrollHeight ?? 0;
  if (navigationType === 'POP' && target > 0) {
    state.restoreFrame = requestAnimationFrame(() => {
      state.restoreFrame = null;
      const node = scrollRef.current;
      if (node && node.scrollTop < target) node.scrollTop = target;
    });
  }
}

/**
 * 插件详情窗口标题跟随显示名：仅在 /plugins/:id 路由挂载（宿主必有 QueryClient）。
 * 静态回退标题由 RouteEffects 写入；数据到达后这里覆盖为显示名并随名称变化同步。
 */
function PluginTitleBridge({ pathname }: { pathname: string }) {
  const label = usePluginPageLabel(pathname);
  useEffect(() => {
    if (label === undefined) return;
    const next = `${label} · subdeck`;
    if (document.title !== next) document.title = next;
  }, [label]);
  return null;
}

/**
 * 2.6.3 固定内容框：滚动位置来源从 `window.scrollY` 改为框内唯一滚动容器
 * `scrollRef.current.scrollTop`；缓存 key、20 条上限与 POP 恢复语义不变。
 * 显示名标签查询需要 QueryClient；测试宿主可能无 Provider，仅插件详情路由才挂载
 * 取标签的子组件，其余路由行为与 4.26.2 完全一致。
 */
function RouteProgress({ progressKey }: { progressKey: string | null }) {
  if (!progressKey) return null;
  return (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-x-0 top-0 z-[var(--z-tooltip)] h-0.5 overflow-hidden"
    >
      <div key={progressKey} className="sd-route-progress h-full w-1/3 bg-accent" />
    </div>
  );
}

export function RouteEffects({
  mainRef,
  scrollRef,
}: {
  mainRef: RefObject<HTMLElement | null>;
  scrollRef: RefObject<HTMLDivElement | null>;
}) {
  const location = useLocation();
  const navigationType = useNavigationType();
  const isPluginDetail = /^\/plugins\/[^/]+$/.test(location.pathname);
  const previousKey = useRef<string | null>(null);
  const previousPathname = useRef<string | null>(null);
  const scrollState = useRef<ScrollState>({ top: 0, height: 0, restoreFrame: null }).current;
  const [progressKey, setProgressKey] = useState<string | null>(null);

  useTrackScrollPosition(scrollRef, scrollState);

  useLayoutEffect(() => {
    const key = routeKey(location.pathname, location.search, location.hash);
    // 离开当前 key：取滚动监听记录与当前 scrollTop 的较大值（新页面更短时 DOM 已被夹小）。
    if (previousKey.current !== null) {
      const current = scrollRef.current?.scrollTop ?? 0;
      saveScroll(previousKey.current, Math.max(scrollState.top, current));
    }
    applyScrollTarget(scrollRef, navigationType, key, scrollState);
    // 仅页面切换时把焦点移到 main；?tab= 等查询参数更新不抢焦点（K-04）。
    const pathnameChanged =
      previousPathname.current !== null && previousPathname.current !== location.pathname;
    if (pathnameChanged) mainRef.current?.focus({ preventScroll: true });
    previousPathname.current = location.pathname;
    previousKey.current = key;

    // /plugins/:id 下窗口标题跟随显示名（PluginTitleBridge）；其余路由用静态页名。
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
    scrollState,
  ]);

  return (
    <>
      {isPluginDetail ? (
        <PluginTitleBridge key={location.pathname} pathname={location.pathname} />
      ) : null}
      <RouteProgress progressKey={progressKey} />
    </>
  );
}
