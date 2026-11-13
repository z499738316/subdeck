import { useEffect, useMemo, useState } from 'react';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useMediaQuery } from '@/hooks/use-ui';
import type { ResolvedTheme } from '@/lib/theme';

/**
 * B 方案特效能力判定（02-ui §2.10）：
 * 粒子/聚光/漂移/视差只在「浅色 + ≥900 + 非 reduced-motion + 非低端」启用；
 * 低端 = hardwareConcurrency ≤ 4、deviceMemory ≤ 4 或 saveData。
 */
export const SCENE_DESKTOP_QUERY = '(min-width: 900px)';

type NavigatorWithHints = Navigator & {
  deviceMemory?: number;
  connection?: { saveData?: boolean };
};

export function isLowEndDevice(): boolean {
  if (typeof navigator === 'undefined') return true;
  const nav = navigator as NavigatorWithHints;
  return (
    (nav.hardwareConcurrency ?? 8) <= 4 ||
    (nav.deviceMemory ?? 8) <= 4 ||
    Boolean(nav.connection?.saveData)
  );
}

function readTheme(): ResolvedTheme {
  if (typeof document === 'undefined') return 'dark';
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}

/** 监听 html[data-theme]，覆盖手动切换与 auto 跟随系统两种路径。 */
export function useDocumentTheme(): ResolvedTheme {
  const [theme, setTheme] = useState<ResolvedTheme>(readTheme);
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(readTheme()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    setTheme(readTheme());
    return () => observer.disconnect();
  }, []);
  return theme;
}

export interface SceneEffectsState {
  theme: ResolvedTheme;
  isDesktop: boolean;
  lowEnd: boolean;
  /** 粒子/聚光/漂移/视差统一开关。 */
  enabled: boolean;
}

export function useSceneEffects(): SceneEffectsState {
  const theme = useDocumentTheme();
  const isDesktop = useMediaQuery(SCENE_DESKTOP_QUERY);
  const reducedMotion = useReducedMotion();
  const lowEnd = useMemo(isLowEndDevice, []);
  const enabled = theme === 'light' && isDesktop && !reducedMotion && !lowEnd;
  return { theme, isDesktop, lowEnd, enabled };
}

export function useDocumentHidden(): boolean {
  const [hidden, setHidden] = useState(
    () => typeof document !== 'undefined' && Boolean(document.hidden),
  );
  useEffect(() => {
    const handler = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', handler);
    return () => document.removeEventListener('visibilitychange', handler);
  }, []);
  return hidden;
}

const SPOTLIGHT_SELECTOR = '[data-sd-spotlight="true"]';

function resetSceneAttrs(root: HTMLElement): void {
  root.dataset.sdMotion = 'static';
  root.dataset.sdSpotlight = 'off';
}

function hideSpotlight(target: HTMLElement | null): void {
  if (!target) return;
  target.style.setProperty('--sd-spot-on', '0');
  target.style.removeProperty('--sd-spot-x');
  target.style.removeProperty('--sd-spot-y');
}

/** 本帧唯一一次布局读取，坐标 clamp 到卡片矩形内。 */
function applySpotlight(target: HTMLElement, spotX: number, spotY: number): void {
  const rect = target.getBoundingClientRect();
  const x = Math.min(Math.max(spotX - rect.left, 0), Math.max(0, rect.width));
  const y = Math.min(Math.max(spotY - rect.top, 0), Math.max(0, rect.height));
  target.style.setProperty('--sd-spot-x', `${x}px`);
  target.style.setProperty('--sd-spot-y', `${y}px`);
  target.style.setProperty('--sd-spot-on', '1');
}

function spotlightTarget(event: PointerEvent, root: HTMLElement): HTMLElement | null {
  const element = event.target instanceof Element ? event.target : null;
  const card = element?.closest<HTMLElement>(SPOTLIGHT_SELECTOR) ?? null;
  return card && card !== root ? card : null;
}

/** 只在浅色桌面启用；每帧 ≤1 次布局读取，leave/scroll/resize 立即熄灭。 */
function bindSpotlight(root: HTMLElement): () => void {
  let frame = 0;
  let target: HTMLElement | null = null;
  let spotX = 0;
  let spotY = 0;

  const clearTarget = () => {
    hideSpotlight(target);
    target = null;
  };

  const apply = () => {
    frame = 0;
    if (target) applySpotlight(target, spotX, spotY);
  };

  const onPointerMove = (event: PointerEvent) => {
    const next = spotlightTarget(event, root);
    if (next !== target) {
      clearTarget();
      target = next;
    }
    if (!target) return;
    spotX = event.clientX;
    spotY = event.clientY;
    if (!frame) frame = window.requestAnimationFrame(apply);
  };

  const onPointerOut = (event: PointerEvent) => {
    if (!target) return;
    const related = event.relatedTarget;
    if (!(related instanceof Node) || !target.contains(related)) clearTarget();
  };

  const onLayoutDismiss = () => clearTarget();

  document.addEventListener('pointermove', onPointerMove, { passive: true });
  document.addEventListener('pointerout', onPointerOut, true);
  document.addEventListener('scroll', onLayoutDismiss, { passive: true, capture: true });
  window.addEventListener('resize', onLayoutDismiss, { passive: true });
  return () => {
    document.removeEventListener('pointermove', onPointerMove);
    document.removeEventListener('pointerout', onPointerOut, true);
    document.removeEventListener('scroll', onLayoutDismiss, true);
    window.removeEventListener('resize', onLayoutDismiss);
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    clearTarget();
    resetSceneAttrs(root);
  };
}

/**
 * 全站场景运行时（AppShell 挂一次）：写 html 能力属性 + 指针聚光事件委托。
 * - CSS 的漂移/视差只认 `data-sd-motion='full'`；
 * - 聚光只认 `data-sd-spotlight='on'`，不 setState、不读 React 状态。
 */
export function useSceneRuntime(): void {
  const { enabled } = useSceneEffects();

  useEffect(() => {
    const root = document.documentElement;
    const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    const spotlightOn = enabled && finePointer;
    root.dataset.sdMotion = enabled ? 'full' : 'static';
    root.dataset.sdSpotlight = spotlightOn ? 'on' : 'off';
    if (!spotlightOn) return () => resetSceneAttrs(root);
    return bindSpotlight(root);
  }, [enabled]);
}
