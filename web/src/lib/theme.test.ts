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

function addThemeMeta(content = '#0a0c0b'): HTMLMetaElement {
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
  it('normalize：system→auto，接受 neon，未知值回退 auto', async () => {
    const { normalizeThemeMode } = await loadTheme();
    expect(normalizeThemeMode('system')).toBe('auto');
    expect(normalizeThemeMode('auto')).toBe('auto');
    expect(normalizeThemeMode('light')).toBe('light');
    expect(normalizeThemeMode('dark')).toBe('dark');
    expect(normalizeThemeMode('neon')).toBe('neon');
    expect(normalizeThemeMode('cyber')).toBe('auto');
    expect(normalizeThemeMode(null)).toBe('auto');
  });

  it('resolveTheme：auto 只返回 light/dark，neon 为显式主题', async () => {
    const { resolveTheme } = await loadTheme();
    mockSystemTheme('light');
    expect(resolveTheme('auto')).toBe('light');
    mockSystemTheme('dark');
    expect(resolveTheme('auto')).toBe('dark');
    expect(resolveTheme('neon')).toBe('neon');
    expect(resolveTheme()).toBe('dark');
  });
});

describe('主题应用与持久化', () => {
  it('setThemeMode(neon)：写存储、data-theme/data-theme-mode 与 meta', async () => {
    const meta = addThemeMeta();
    const { getThemeMode, setThemeMode } = await loadTheme();

    setThemeMode('neon');

    expect(getThemeMode()).toBe('neon');
    expect(localStorage.getItem(THEME_KEY)).toBe('neon');
    expect(document.documentElement.getAttribute('data-theme')).toBe('neon');
    expect(document.documentElement.getAttribute('data-theme-mode')).toBe('neon');
    expect(meta.getAttribute('content')).toBe('#05060b');
  });

  it('legacy key 迁移：system 归一化为 auto，不透传旧写法', async () => {
    localStorage.setItem(LEGACY_THEME_KEY, 'system');
    const { getThemeMode } = await loadTheme();

    expect(getThemeMode()).toBe('auto');
    expect(localStorage.getItem(THEME_KEY)).toBe('auto');
    expect(localStorage.getItem(LEGACY_THEME_KEY)).toBeNull();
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

describe('theme-init 首帧脚本', () => {
  it('已保存 neon：不被系统浅色覆盖，写 neon meta', () => {
    mockSystemTheme('light');
    localStorage.setItem(THEME_KEY, 'neon');
    const meta = addThemeMeta();

    runThemeInit();

    expect(document.documentElement.getAttribute('data-theme')).toBe('neon');
    expect(document.documentElement.getAttribute('data-theme-mode')).toBe('neon');
    expect(localStorage.getItem(THEME_KEY)).toBe('neon');
    expect(meta.getAttribute('content')).toBe('#05060b');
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
