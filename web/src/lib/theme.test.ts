import initScript from '../../public/theme-init.js?raw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const THEME_KEY = 'subdeck:theme';
const LEGACY_THEME_KEY = 'configdeck:theme';

function mockSystemTheme(theme: 'light' | 'dark'): void {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: theme === 'light' && query.includes('prefers-color-scheme: light'),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(() => false),
      }) as unknown as MediaQueryList,
  );
}

async function loadTheme() {
  vi.resetModules();
  return import('@/lib/theme');
}

function addThemeMeta(content = '#0e1013'): HTMLMetaElement {
  const meta = document.createElement('meta');
  meta.name = 'theme-color';
  meta.content = content;
  document.head.append(meta);
  return meta;
}

function runThemeInit(): void {
  new Function(initScript)();
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('data-theme-mode');
  document.documentElement.removeAttribute('data-document-hidden');
  document.querySelector('meta[name="theme-color"]')?.remove();
  delete (window as unknown as Record<string, unknown>).__subdeckThemeVisibilityBound;
  mockSystemTheme('dark');
});

afterEach(() => {
  Reflect.deleteProperty(document, 'hidden');
});

describe('主题归一化与解析', () => {
  it('normalize：system→auto，neon→dark，未知值回退 auto', async () => {
    const { normalizeThemeMode } = await loadTheme();
    expect(normalizeThemeMode('system')).toBe('auto');
    expect(normalizeThemeMode('auto')).toBe('auto');
    expect(normalizeThemeMode('light')).toBe('light');
    expect(normalizeThemeMode('dark')).toBe('dark');
    expect(normalizeThemeMode('neon')).toBe('dark');
    expect(normalizeThemeMode('cyber')).toBe('auto');
    expect(normalizeThemeMode(null)).toBe('auto');
  });

  it('resolveTheme：auto 只返回 light/dark，没有第三套主题', async () => {
    const { resolveTheme } = await loadTheme();
    mockSystemTheme('light');
    expect(resolveTheme('auto')).toBe('light');
    mockSystemTheme('dark');
    expect(resolveTheme('auto')).toBe('dark');
    expect(resolveTheme()).toBe('dark');
  });

  it('已存 neon：加载时回落 dark 并改写存储值', async () => {
    localStorage.setItem(THEME_KEY, 'neon');
    const { getThemeMode } = await loadTheme();

    expect(getThemeMode()).toBe('dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
  });
});

describe('主题应用与持久化', () => {
  it('setThemeMode(dark)：写存储、data-theme/data-theme-mode 与 meta 兜底色', async () => {
    const meta = addThemeMeta();
    const { getThemeMode, setThemeMode } = await loadTheme();

    setThemeMode('dark');

    expect(getThemeMode()).toBe('dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme-mode')).toBe('dark');
    expect(meta.getAttribute('content')).toBe('#0e1013');
  });

  it('setThemeMode(light)：meta 兜底色为暖纸白', async () => {
    const meta = addThemeMeta();
    const { setThemeMode } = await loadTheme();

    setThemeMode('light');

    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(meta.getAttribute('content')).toBe('#f3f1ee');
  });

  it('visibilitychange 只注册一个监听并同步 data-document-hidden', async () => {
    const addSpy = vi.spyOn(document, 'addEventListener');
    await loadTheme();
    const afterFirst = addSpy.mock.calls.filter(([type]) => type === 'visibilitychange').length;
    expect(afterFirst).toBe(1);

    await loadTheme();
    const afterSecond = addSpy.mock.calls.filter(([type]) => type === 'visibilitychange').length;
    expect(afterSecond).toBe(1);

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(document.documentElement.hasAttribute('data-document-hidden')).toBe(true);

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(document.documentElement.hasAttribute('data-document-hidden')).toBe(false);
  });
});

describe('legacy 主题键迁移', () => {
  it('legacy key 迁移：system 归一化为 auto，不透传旧写法', async () => {
    localStorage.setItem(LEGACY_THEME_KEY, 'system');
    const { getThemeMode } = await loadTheme();

    expect(getThemeMode()).toBe('auto');
    expect(localStorage.getItem(THEME_KEY)).toBe('auto');
    expect(localStorage.getItem(LEGACY_THEME_KEY)).toBeNull();
  });

  it('legacy key 为 neon：迁移为 dark，不重新引入霓虹', async () => {
    localStorage.setItem(LEGACY_THEME_KEY, 'neon');
    const { getThemeMode } = await loadTheme();

    expect(getThemeMode()).toBe('dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(localStorage.getItem(LEGACY_THEME_KEY)).toBeNull();
  });
});

describe('theme-init 首帧脚本', () => {
  it('已保存 neon：首帧即 dark、改写存储为 dark，不落霓虹 meta', () => {
    mockSystemTheme('light');
    localStorage.setItem(THEME_KEY, 'neon');
    const meta = addThemeMeta();

    runThemeInit();

    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme-mode')).toBe('dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(meta.getAttribute('content')).toBe('#0e1013');
  });

  it('旧值 system：归一化为 auto 并回写存储', () => {
    mockSystemTheme('dark');
    localStorage.setItem(THEME_KEY, 'system');

    runThemeInit();

    expect(localStorage.getItem(THEME_KEY)).toBe('auto');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme-mode')).toBe('auto');
  });

  it('legacy auto：迁移到 subdeck:theme 并清理旧键', () => {
    mockSystemTheme('light');
    localStorage.setItem(LEGACY_THEME_KEY, 'auto');

    runThemeInit();

    expect(localStorage.getItem(THEME_KEY)).toBe('auto');
    expect(localStorage.getItem(LEGACY_THEME_KEY)).toBeNull();
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.getAttribute('data-theme-mode')).toBe('auto');
  });
});
