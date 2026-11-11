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

const SPOTLIGHT_SELECTOR = '[data-sd-spotlight]';

/**
 * 全站场景运行时（AppShell 挂一次）：写 html 能力属性 + 指针聚光事件委托。
 * - CSS 的漂移/视差只认 `data-sd-motion='full'`；
 * - 聚光只认 `data-sd-spotlight='on'`，不 setState、不读 React 状态。
 */
export function useSceneRuntime(): void {
  const { enabled } = useSceneEffects();

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.sdMotion = enabled ? 'full' : 'static';
    const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    const spotlightOn = enabled && finePointer;
    root.dataset.sdSpotlight = spotlightOn ? 'on' : 'off';
    if (!spotlightOn) return;

    let frame = 0;
    let target: HTMLElement | null = null;
    let spotX = 0;
    let spotY = 0;

    const apply = () => {
      frame = 0;
      if (!target) return;
      target.style.setProperty('--sd-spot-x', `${spotX}px`);
      target.style.setProperty('--sd-spot-y', `${spotY}px`);
    };

    const onPointerMove = (event: PointerEvent) => {
      const element = event.target instanceof Element ? event.target : null;
      const card = element?.closest<HTMLElement>(SPOTLIGHT_SELECTOR) ?? null;
      if (!card) {
        target = null;
        return;
      }
      const rect = card.getBoundingClientRect();
      target = card;
      spotX = event.clientX - rect.left;
      spotY = event.clientY - rect.top;
      if (!frame) frame = window.requestAnimationFrame(apply);
    };

    document.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => {
      document.removeEventListener('pointermove', onPointerMove);
      if (frame) window.cancelAnimationFrame(frame);
      root.dataset.sdSpotlight = 'off';
    };
  }, [enabled]);
}
