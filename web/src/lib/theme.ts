import { useSyncExternalStore } from 'react';

export type ThemeMode = 'auto' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_KEY = 'subdeck:theme';

const listeners = new Set<(mode: ThemeMode) => void>();
let mode: ThemeMode = readStoredMode();

/** 3.0 无历史用户：只接受 light/dark，其余（含已删除的 neon）统一回退 auto。 */
export function normalizeThemeMode(value: string | null): ThemeMode {
  return value === 'light' || value === 'dark' ? value : 'auto';
}

function readStoredMode(): ThemeMode {
  try {
    return normalizeThemeMode(localStorage.getItem(THEME_KEY));
  } catch {
    return 'auto';
  }
}

function systemTheme(): ResolvedTheme {
  if (typeof window === 'undefined') return 'dark';
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

/** auto 只决定浅色/深色，没有第三个主题。 */
export function resolveTheme(value: ThemeMode = mode): ResolvedTheme {
  return value === 'auto' ? systemTheme() : value;
}

export function getThemeMode(): ThemeMode {
  return mode;
}

const THEME_COLOR_FALLBACK: Record<ResolvedTheme, string> = {
  light: '#dbe8f2',
  dark: '#0a1220',
};

/** 主题色以 tokens.css 的 --color-bg 为准；CSS 尚未加载（如首屏初始化）时才用常量兜底。 */
function themeColor(resolved: ResolvedTheme): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--color-bg').trim();
  return value || THEME_COLOR_FALLBACK[resolved];
}

export function applyTheme(): void {
  if (typeof document === 'undefined') return;
  const resolved = resolveTheme();
  const root = document.documentElement;
  root.setAttribute('data-theme', resolved);
  root.setAttribute('data-theme-mode', mode);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', themeColor(resolved));
}

export function setThemeMode(next: ThemeMode): void {
  mode = next;
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    /* 隐私模式下忽略持久化失败 */
  }
  applyTheme();
  listeners.forEach((listener) => listener(mode));
}

export function subscribeTheme(listener: (mode: ThemeMode) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTheme(): {
  mode: ThemeMode;
  resolved: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
} {
  const mode = useSyncExternalStore(
    (listener) => subscribeTheme(() => listener()),
    getThemeMode,
    getThemeMode,
  );
  return { mode, resolved: resolveTheme(mode), setMode: setThemeMode };
}

function syncDocumentHidden(): void {
  if (typeof document === 'undefined') return;
  document.documentElement.toggleAttribute('data-document-hidden', document.hidden);
}

type VisibilityBoundWindow = Window & {
  __subdeckThemeVisibilityBound?: boolean;
  __subdeckThemeMediaBound?: boolean;
};

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  // 整个应用只注册一个 visibilitychange；HMR/测试重复求值模块时用 window 标记去重。
  const boundWindow = window as VisibilityBoundWindow;
  if (!boundWindow.__subdeckThemeVisibilityBound) {
    boundWindow.__subdeckThemeVisibilityBound = true;
    syncDocumentHidden();
    document.addEventListener('visibilitychange', syncDocumentHidden);
  }
  if (!boundWindow.__subdeckThemeMediaBound) {
    boundWindow.__subdeckThemeMediaBound = true;
    window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
      if (mode !== 'auto') return;
      applyTheme();
      // 通知订阅者重新计算 resolved，避免菜单文案/Toaster 主题停留在旧值。
      listeners.forEach((listener) => listener(mode));
    });
  }
}
