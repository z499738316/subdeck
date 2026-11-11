import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

function readStyle(file: string): string {
  for (const candidate of [
    path.resolve(process.cwd(), 'src/styles', file),
    path.resolve(process.cwd(), 'web/src/styles', file),
  ]) {
    if (existsSync(candidate)) return readFileSync(candidate, 'utf8');
  }
  throw new Error(`找不到样式文件：${file}`);
}

const tokensCss = readStyle('tokens.css');
const globalsCss = readStyle('globals.css');
const sceneCss = readStyle('scene.css');

function expectAll(source: string, items: string[]): void {
  for (const item of items) expect(source).toContain(item);
}

/**
 * 主题与动效契约（02-ui §5、§6）：
 * - 只剩 dark / light 两套主题，不再有霓虹；
 * - 主色为石墨黑 + 铜色，不再使用旧的荧光绿；
 * - 动效时长/缓动统一由令牌提供。
 */
describe('主题令牌契约', () => {
  it('只声明 dark / light 两套主题，不残留 neon', () => {
    const themes = [...tokensCss.matchAll(/:root\[data-theme='([^']+)'\]/g)].map(
      (match) => match[1],
    );
    expect(new Set(themes)).toEqual(new Set(['light']));
    expect(tokensCss).not.toMatch(/neon/i);
    expect(globalsCss).not.toMatch(/neon/i);

    const darkThemes = [...globalsCss.matchAll(/data-theme='([^']+)'/g)].map((match) => match[1]);
    expect(new Set(darkThemes).has('neon')).toBe(false);
  });

  it('石墨黑 + 铜色：旧的荧光绿主色已移除', () => {
    for (const legacy of ['#c9f75f', '#dcff86', '#2f6b1f', '#245616']) {
      expect(tokensCss.toLowerCase()).not.toContain(legacy);
    }
    expect(tokensCss).toContain('--color-accent: #e2915f;');
    expect(tokensCss).toContain('--color-accent: #9c4a20;');
    expect(tokensCss).toContain('--color-accent-strong: #f3b58f;');
    expect(tokensCss).toContain('--color-accent-soft: rgba(226, 145, 95, 0.12);');
  });

  it('动效令牌齐全且数值符合 02-ui §6.1', () => {
    expectAll(tokensCss, [
      '--duration-instant: 0ms;',
      '--duration-press: 100ms;',
      '--duration-fast: 120ms;',
      '--duration-base: 160ms;',
      '--duration-enter: 200ms;',
      '--duration-exit: 160ms;',
      '--duration-stagger: 24ms;',
      '--duration-route-progress: 320ms;',
      '--ease-out: cubic-bezier(0.2, 0.8, 0.2, 1);',
      '--ease-enter: cubic-bezier(0.05, 0.7, 0.1, 1);',
      '--ease-exit: cubic-bezier(0.3, 0, 0.8, 0.15);',
      '--ease-in-out: cubic-bezier(0.4, 0, 0.2, 1);',
    ]);
  });
});

describe('2.2.0 暖色基座契约', () => {
  it('动效只动 transform / opacity，且 reduced-motion 全局关闭', () => {
    expect(globalsCss).toContain('@media (prefers-reduced-motion: reduce)');
    expectAll(globalsCss, [
      '.sd-page-enter',
      '.sd-pressable',
      '.sd-dialog-content',
      '.sd-list-enter',
      '.sd-hover-line',
      '.sd-skeleton',
    ]);
    // 2.2.0 B 方案允许暖光/粒子，但禁止滚动吸附（不劫持滚动）。
    expect(globalsCss).not.toMatch(/scroll-snap/);
    expectAll(sceneCss, [
      '.sd-particle',
      '.sd-scene-drift',
      '.sd-scene-parallax',
      'animation-timeline: view()',
      '.sd-card-paper',
      '.sd-console-band',
    ]);
  });

  it('浅色暖纸基座：大面积表面偏暖、深色 --color-* 逐条保留', () => {
    expectAll(tokensCss, [
      '--color-bg: #efe7da;',
      '--color-surface: #f7f1e6;',
      '--color-surface-raised: #faf4ea;',
      '--color-surface-sunken: #e9dfd0;',
      '--color-border: #8a7458;',
      '--color-border-strong: #d7c7b3;',
      '--color-border-control: #85725c;',
      '--color-bg: #0e1013;',
      '--color-surface: #15181c;',
      '--color-border: #717b86;',
      '--color-text: #eceef0;',
      '--color-accent: #e2915f;',
    ]);
    // 旧浅色大表面值不得残留。
    for (const legacy of ['#f3f1ee', '#fbfaf8', '#ffffff']) {
      expect(tokensCss.toLowerCase()).not.toContain(legacy);
      expect(globalsCss.toLowerCase()).not.toContain(legacy);
      expect(sceneCss.toLowerCase()).not.toContain(legacy);
    }
  });
});

describe('2.2.0 圆角与特效 token', () => {
  it('圆角层级与特效 token / @theme 别名齐全', () => {
    expectAll(tokensCss, [
      '--radius-xs: 6px;',
      '--radius-sm: 8px;',
      '--radius-md: 12px;',
      '--radius-lg: 14px;',
      '--radius-xl: 18px;',
      '--sd-border-soft: #e6dbc8;',
      '--sd-border-card: #d7c7b3;',
      '--sd-border-card: var(--color-border);',
      '--sd-halo: rgba(184, 105, 52, 0.12);',
      '--sd-scene-base: #efe7da;',
      '--sd-scene-top: #f6ebd8;',
      '--sd-band-strong: rgba(233, 223, 208, 0.8);',
      '--sd-spotlight: rgba(255, 236, 200, 0.1);',
      '--sd-particle: rgba(156, 74, 32, 0.22);',
      '--color-border-soft: var(--sd-border-soft);',
      '--color-border-card: var(--sd-border-card);',
      '--color-halo: var(--sd-halo);',
      '--color-band: var(--sd-band);',
      '--color-band-strong: var(--sd-band-strong);',
      '--color-sheen: var(--sd-sheen);',
      '--color-spotlight: var(--sd-spotlight);',
      '--color-particle: var(--sd-particle);',
    ]);
    // 深色特效 token 必须是 transparent / 既有 token，不引入深色暖光。
    for (const token of ['--sd-glow: transparent;', '--sd-haze: transparent;']) {
      expect(tokensCss).toContain(token);
    }
    expect(tokensCss).toMatch(/--sd-sheen: transparent;/);
    expect(tokensCss).toMatch(/--sd-spotlight: transparent;/);
    expect(tokensCss).toMatch(/--sd-particle: transparent;/);
  });
});

describe('2.2.0 特效降级契约', () => {
  it('新特效全部有 reduced-motion 与页面隐藏降级', () => {
    const reduced = globalsCss.slice(globalsCss.indexOf('@media (prefers-reduced-motion: reduce)'));
    expectAll(reduced, [
      '.sd-scene-drift::before',
      '.sd-scene-parallax',
      '.sd-card-paper::before',
      '.sd-particles',
    ]);
    expect(globalsCss).toContain(
      ":root[data-document-hidden][data-sd-motion='full'] .sd-scene-drift::before",
    );
  });

  it('漂移/视差只允许浅色 + ≥900 + 非低端启用', () => {
    expect(sceneCss).toContain(
      "[data-theme='light'][data-sd-motion='full'] .sd-scene-drift::before",
    );
    expect(sceneCss).toContain("[data-theme='light'][data-sd-motion='full'] .sd-scene-parallax");
    expect(sceneCss).toContain('(width >= 900px) and (prefers-reduced-motion: no-preference)');
  });
});
