import { useSyncExternalStore } from 'react';

export type ThemeMode = 'auto' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_KEY = 'subdeck:theme';
export const LEGACY_THEME_KEY = 'configdeck:theme';

const listeners = new Set<(mode: ThemeMode) => void>();
let mode: ThemeMode = readStoredMode();

function normalize(value: string | null): ThemeMode {
  if (value === 'light' || value === 'dark') return value;
  if (value === 'auto' || value === 'system') return 'auto';
  return 'auto';
}

function readStoredMode(): ThemeMode {
  try {
    const legacy = localStorage.getItem(LEGACY_THEME_KEY);
    if (legacy !== null) {
      const migrated = normalize(legacy);
      localStorage.setItem(THEME_KEY, migrated);
      localStorage.removeItem(LEGACY_THEME_KEY);
      return migrated;
    }
    return normalize(localStorage.getItem(THEME_KEY));
  } catch {
    return 'auto';
  }
}

function systemTheme(): ResolvedTheme {
  if (typeof window === 'undefined') return 'dark';
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export function resolveTheme(value: ThemeMode = mode): ResolvedTheme {
  return value === 'auto' ? systemTheme() : value;
}

export function getThemeMode(): ThemeMode {
  return mode;
}

const THEME_COLOR_FALLBACK: Record<ResolvedTheme, string> = {
  light: '#f2f3ed',
  dark: '#0a0c0b',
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

if (typeof window !== 'undefined') {
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if (mode === 'auto') applyTheme();
  });
}
