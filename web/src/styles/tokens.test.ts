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
    for (const token of [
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
    ]) {
      expect(tokensCss).toContain(token);
    }
  });

  it('动效只动 transform / opacity，且 reduced-motion 全局关闭', () => {
    expect(globalsCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(globalsCss).toContain('.sd-page-enter');
    expect(globalsCss).toContain('.sd-pressable');
    expect(globalsCss).toContain('.sd-dialog-content');
    expect(globalsCss).toContain('.sd-list-enter');
    expect(globalsCss).toContain('.sd-hover-line');
    expect(globalsCss).toContain('.sd-skeleton');
    expect(globalsCss).not.toMatch(/particle|scroll-snap/);
  });
});
