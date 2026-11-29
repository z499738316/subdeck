import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

function readFirst(candidates: string[], label: string): string {
  for (const candidate of candidates) {
    if (existsSync(candidate)) return readFileSync(candidate, 'utf8');
  }
  throw new Error(`找不到${label}`);
}

function readStyle(file: string): string {
  return readFirst(
    [
      path.resolve(process.cwd(), 'src/styles', file),
      path.resolve(process.cwd(), 'web/src/styles', file),
    ],
    `样式文件：${file}`,
  );
}

function readWeb(relative: string): string {
  return readFirst(
    // 优先读 web/ 源码，避免命中仓库根 public/ 下的构建产物。
    [path.resolve(process.cwd(), 'web', relative), path.resolve(process.cwd(), relative)],
    `前端文件：${relative}`,
  );
}

const tokensCss = readStyle('tokens.css');
const globalsCss = readStyle('globals.css');
const sceneCss = readStyle('scene.css');

function expectAll(source: string, items: string[]): void {
  for (const item of items) expect(source).toContain(item);
}

/** 取顶层选择器块的声明文本；tokens.css 的主题块没有嵌套规则。 */
function blockOf(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const block = css.match(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`))?.[1];
  if (!block) throw new Error(`缺少 ${selector} 块`);
  return block;
}

function declarations(block: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    map.set(match[1], match[2].replace(/\s+/g, ' ').trim());
  }
  return map;
}

const darkTokens = declarations(blockOf(tokensCss, ':root'));
const lightTokens = declarations(blockOf(tokensCss, ":root[data-theme='light']"));

function token(map: Map<string, string>, name: string): string {
  const value = map.get(name);
  if (!value) throw new Error(`缺少 token ${name}`);
  return value;
}

type Rgb = [number, number, number];

function hexToRgb(hex: string): Rgb {
  const raw = hex.replace('#', '').trim();
  const full = raw.length === 3 ? [...raw].map((char) => char + char).join('') : raw;
  if (!/^[0-9a-f]{6}$/i.test(full)) throw new Error(`不是 6 位 hex：${hex}`);
  return [0, 2, 4].map((index) => Number.parseInt(full.slice(index, index + 2), 16)) as Rgb;
}

function relativeLuminance([r, g, b]: Rgb): number {
  const linear = (value: number): number => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrastRatio(a: string, b: string): number {
  const first = relativeLuminance(hexToRgb(a));
  const second = relativeLuminance(hexToRgb(b));
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function hueOf([r, g, b]: Rgb): number {
  const red = r / 255;
  const green = g / 255;
  const blue = b / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const delta = max - min;
  if (delta === 0) return 0;
  let value: number;
  if (max === red) value = ((green - blue) / delta) % 6;
  else if (max === green) value = (blue - red) / delta + 2;
  else value = (red - green) / delta + 4;
  return (value * 60 + 360) % 360;
}

function expectContrast(foreground: string, background: string, minimum: number): void {
  const ratio = contrastRatio(token(lightTokens, foreground), token(lightTokens, background));
  expect(ratio, `${foreground} / ${background}`).toBeGreaterThanOrEqual(minimum);
}

const DARK_EXPECTED = [
  '--color-bg: #0a1220;',
  '--color-bg-grid: rgba(80, 160, 220, 0.04);',
  '--color-surface: #0a1524;',
  '--color-surface-raised: #0e1c2e;',
  '--color-surface-sunken: #040a12;',
  '--color-surface-hover: #102338;',
  '--color-surface-active: #163049;',
  '--color-border: #223a58;',
  '--color-border-strong: #3d5a7c;',
  '--color-border-control: #56718f;',
  '--color-border-control-hover: #7d97b3;',
  '--color-text: #eff7ff;',
  '--color-text-soft: #bdc9d9;',
  '--color-muted: #8fa3bc;',
  '--color-dim: #7a8fa8;',
  '--color-accent: #35e4ff;',
  '--color-accent-fill: #1fc8e6;',
  '--color-accent-strong: #7defff;',
  '--color-on-accent: #04161e;',
  '--color-accent-soft: rgba(53, 228, 255, 0.12);',
  '--color-accent-border: rgba(53, 228, 255, 0.34);',
  '--color-info: #6cb6ff;',
  '--color-success: #63d29a;',
  '--color-warn: #efc25c;',
  '--color-danger: #f2777f;',
  '--color-danger-strong: #ff5c66;',
  '--color-on-danger: #1b120c;',
  '--color-focus: #7defff;',
  '--color-overlay: rgba(2, 6, 12, 0.82);',
  '--color-selection: rgba(53, 228, 255, 0.26);',
  '--color-code-bg: #03080f;',
  '--color-code-text: #dce8f5;',
  '--color-code-gutter: #6e829b;',
  '--color-code-active: rgba(53, 228, 255, 0.07);',
  '--color-scrollbar: #3d5a7c;',
  '--color-scrollbar-hover: #58789c;',
  '--color-brand-bg: #06101c;',
  '--color-brand-text: #eaf9ff;',
  '--color-brand-accent: #35e4ff;',
];

const LIGHT_EXPECTED = [
  '--color-bg: #dbe8f2;',
  '--color-bg-grid: rgba(30, 90, 130, 0.05);',
  '--color-surface: #f0f8ff;',
  '--color-surface-raised: #f5faff;',
  '--color-surface-sunken: #cfe0ee;',
  '--color-surface-hover: #e7f2fb;',
  '--color-surface-active: #dbeaf6;',
  '--color-border: #647d94;',
  '--color-border-strong: #cbdde9;',
  '--color-border-control: #5d748b;',
  '--color-border-control-hover: #46596d;',
  '--color-text: #10222f;',
  '--color-text-soft: #2a3f52;',
  '--color-muted: #435a6e;',
  '--color-dim: #445a6f;',
  '--color-accent: #0a5f75;',
  '--color-accent-fill: #0e7490;',
  '--color-accent-strong: #074c5e;',
  '--color-on-accent: #f2fdff;',
  '--color-on-danger: #f4f9ff;',
  '--color-accent-soft: rgba(10, 95, 117, 0.1);',
  '--color-accent-border: #4d7aa8;',
  '--color-info: #1d5f9e;',
  '--color-success: #176743;',
  '--color-warn: #7a5200;',
  '--color-danger: #ae1f2d;',
  '--color-danger-strong: #8d1622;',
  '--color-info-soft: rgba(29, 95, 158, 0.1);',
  '--color-focus: #0a5f75;',
  '--color-focus-on-accent: #f2fdff;',
  '--color-overlay: rgba(16, 36, 52, 0.4);',
  '--color-selection: rgba(10, 95, 117, 0.18);',
  '--color-code-bg: #e9f2fa;',
  '--color-code-text: #10222f;',
  '--color-code-gutter: #4b6176;',
  '--color-code-active: rgba(10, 95, 117, 0.07);',
  '--color-scrollbar: #5c738c;',
  '--color-scrollbar-hover: #4f657b;',
  '--color-brand-bg: #0a1f2e;',
  '--color-brand-text: #eaf9ff;',
  '--color-brand-accent: #7defff;',
  '--color-chart-1: #1f5c96;',
  '--color-chart-2: #0b6b70;',
  '--color-chart-4: #4a4fa3;',
  '--color-chart-5: #7a4b8f;',
  '--color-chart-6: #a3243a;',
  '--color-chart-7: #5c6b7a;',
  '--color-chart-8: #8f7ac0;',
  '--color-chart-grid: rgba(30, 90, 130, 0.1);',
  '--color-chart-axis: #435a6e;',
  '--color-syntax-key: #1d4f8a;',
  '--color-syntax-string: #0b6475;',
  '--color-syntax-number: #6b4fa8;',
  '--color-syntax-literal: #9a2f5f;',
  '--color-syntax-comment: #4b6176;',
  '--color-syntax-punct: #2b3a4a;',
];

const LIGHT_AMBIENT = [
  '--sd-border-soft: #cfdfec;',
  '--sd-border-card: #cfdfec;',
  '--sd-halo: rgba(10, 95, 117, 0.12);',
  '--sd-glow: rgba(48, 110, 255, 0.08);',
  '--sd-haze: transparent;',
  '--sd-sand: transparent;',
  '--sd-scene-base: #dbe8f2;',
  '--sd-scene-top: #f0f8ff;',
  '--sd-band: transparent;',
  '--sd-band-strong: #cfe0ee;',
  '--sd-sheen: rgba(255, 255, 255, 0.32);',
  '--sd-spotlight: transparent;',
  '--sd-particle: transparent;',
  '--shadow-pop: 0 14px 36px rgba(20, 40, 64, 0.16), 0 2px 6px rgba(20, 40, 64, 0.08);',
  '--shadow-inset: inset 0 1px 2px rgba(20, 55, 85, 0.07);',
  '--sd-chrome-bg: rgba(219, 232, 242, 0.72);',
  '--sd-panel-header-bg: rgba(248, 252, 255, 0.72);',
  '--sd-inner-radius: 10px;',
];

const LIGHT_SURFACES = [
  '--color-bg',
  '--color-surface',
  '--color-surface-raised',
  '--color-surface-sunken',
];

const LIGHT_TEXT_PAIRS: [string, string][] = [
  ['--color-text', '--color-bg'],
  ['--color-text', '--color-surface'],
  ['--color-text', '--color-surface-raised'],
  ['--color-text-soft', '--color-bg'],
  ['--color-text-soft', '--color-surface'],
  ['--color-text-soft', '--color-surface-sunken'],
  ['--color-muted', '--color-bg'],
  ['--color-muted', '--color-surface'],
  ['--color-muted', '--color-surface-raised'],
  ['--color-muted', '--color-surface-sunken'],
  ['--color-dim', '--color-surface'],
  ['--color-dim', '--color-surface-sunken'],
  ['--color-dim', '--color-surface-active'],
  ['--color-accent', '--color-surface'],
  ['--color-on-accent', '--color-accent-fill'],
  ['--color-on-danger', '--color-danger-strong'],
  ['--color-on-danger', '--color-danger'],
  ['--color-info', '--color-surface'],
  ['--color-success', '--color-surface'],
  ['--color-warn', '--color-surface'],
  ['--color-danger', '--color-surface'],
  ['--color-code-text', '--color-code-bg'],
  ['--color-code-gutter', '--color-code-bg'],
  ['--color-syntax-key', '--color-code-bg'],
  ['--color-syntax-string', '--color-code-bg'],
  ['--color-syntax-number', '--color-code-bg'],
  ['--color-syntax-literal', '--color-code-bg'],
  ['--color-syntax-comment', '--color-code-bg'],
  ['--color-syntax-punct', '--color-code-bg'],
  ['--color-chart-axis', '--color-surface'],
];

const LIGHT_BOUNDARY_PAIRS: [string, string][] = [
  ['--color-border', '--color-surface'],
  ['--color-border-control', '--color-surface-sunken'],
  ['--color-border-control', '--color-surface-raised'],
  ['--color-focus', '--color-surface'],
  ['--color-accent-border', '--color-surface'],
  ['--color-scrollbar', '--color-bg'],
];

const LIGHT_DECORATIVE_PAIRS: [string, string][] = [
  ['--color-border-strong', '--color-surface'],
  ['--color-border-strong', '--color-surface-raised'],
  ['--sd-border-soft', '--color-surface'],
  ['--sd-border-card', '--color-surface-raised'],
];

const LEGACY_COPPER = ['#e2915f', '#f3b58f', '#9a6244', '#fff3e8', 'rgba(226, 145, 95'];

const LEGACY_WARM = [
  '#efe7da',
  '#f7f1e6',
  '#faf4ea',
  '#e9dfd0',
  '#f2eadc',
  '#e8ddc9',
  '#e6dbc8',
  '#d7c7b3',
  '#f6ebd8',
];

/**
 * 主题与动效契约（02-ui §2、§5、§6）：
 * - 只剩 dark / light 两套主题，不再有霓虹；
 * - 深色 Graphite & Copper 逐条保留；浅色 2.3.0 为「钢蓝冷雾」，不得残留 2.2.0 暖纸色；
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

  it('深色 Graphite Cyan + 浅色 Steel Cyan；旧霓虹与铜色清零', () => {
    for (const legacy of ['#c9f75f', '#dcff86', '#2f6b1f', '#245616']) {
      expect(tokensCss.toLowerCase()).not.toContain(legacy);
    }
    expect(tokensCss).toContain('--color-accent: #35e4ff;');
    expect(tokensCss).toContain('--color-accent-fill: #1fc8e6;');
    expect(tokensCss).toContain('--color-accent-strong: #7defff;');
    expect(tokensCss).toContain('--color-accent-soft: rgba(53, 228, 255, 0.12);');
    expect(tokensCss).toContain('--color-accent: #0a5f75;');
    expect(tokensCss).toContain('--color-accent-fill: #0e7490;');
    expect(tokensCss).toContain('--color-accent-strong: #074c5e;');
    expect(tokensCss).toContain('--color-accent-soft: rgba(10, 95, 117, 0.1);');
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

describe('深色主题 Graphite Pro 色板', () => {
  it('深色 :root 保留 60 个基础 --color-* + 8 个侧栏色 token，关键值符合 v3', () => {
    const darkColorTokens = [...darkTokens.keys()].filter((name) => name.startsWith('--color-'));
    // 基础 60 个 + 2.6.0 新增 8 个 --color-sidebar-*。
    expect(darkColorTokens).toHaveLength(68);
    expect(darkColorTokens.filter((name) => name.startsWith('--color-sidebar-'))).toHaveLength(8);
    expectAll(tokensCss, DARK_EXPECTED);
    expect(darkTokens.get('--color-bg')).toBe('#0a1220');
    expect(darkTokens.get('--color-border')).toBe('#223a58');
    expect(darkTokens.get('--color-accent')).toBe('#35e4ff');
  });
});

describe('danger 实底对比度（CSS P1-3）', () => {
  it('深色 on-danger 在 danger-strong / danger 上达到 AA（6.127 / 6.782）', () => {
    const strong = contrastRatio(
      token(darkTokens, '--color-on-danger'),
      token(darkTokens, '--color-danger-strong'),
    );
    const hover = contrastRatio(
      token(darkTokens, '--color-on-danger'),
      token(darkTokens, '--color-danger'),
    );
    expect(strong).toBeCloseTo(6.127, 2);
    expect(hover).toBeCloseTo(6.782, 2);
    expect(strong).toBeGreaterThanOrEqual(4.5);
    expect(hover).toBeGreaterThanOrEqual(4.5);
  });

  it('浅色 on-danger 在 danger-strong / danger 上达到 AA（8.739 / 6.540）', () => {
    const strong = contrastRatio(
      token(lightTokens, '--color-on-danger'),
      token(lightTokens, '--color-danger-strong'),
    );
    const hover = contrastRatio(
      token(lightTokens, '--color-on-danger'),
      token(lightTokens, '--color-danger'),
    );
    expect(strong).toBeCloseTo(8.739, 2);
    expect(hover).toBeCloseTo(6.54, 2);
    expect(strong).toBeGreaterThanOrEqual(4.5);
    expect(hover).toBeGreaterThanOrEqual(4.5);
  });
});

describe('2.3.0 浅色 token 全量冷调化', () => {
  it('表面 / 文字 / 边框 / 强调 / 状态 / 代码 / 图表 token 为 Steel Pro 色板', () => {
    expectAll(tokensCss, LIGHT_EXPECTED);
  });

  it('浅色氛围层与阴影全部冷调化', () => {
    expectAll(tokensCss, LIGHT_AMBIENT);
  });
});

describe('2.3.0 浅色冷调与对比度契约', () => {
  it('四个大表面：B−R≥8、G>R、H 195–265°、相对亮度 ≤0.96', () => {
    for (const name of LIGHT_SURFACES) {
      const rgb = hexToRgb(token(lightTokens, name));
      expect(rgb[2] - rgb[0], `${name} B−R`).toBeGreaterThanOrEqual(8);
      expect(rgb[1], `${name} G>R`).toBeGreaterThan(rgb[0]);
      const hue = hueOf(rgb);
      expect(hue, `${name} H`).toBeGreaterThanOrEqual(195);
      expect(hue, `${name} H`).toBeLessThanOrEqual(265);
      expect(relativeLuminance(rgb), `${name} 相对亮度`).toBeLessThanOrEqual(0.96);
    }
  });

  it('分层靠色相而非亮度：三个表面与页面底对比度 ≤1.25', () => {
    const background = token(lightTokens, '--color-bg');
    for (const name of LIGHT_SURFACES.slice(1)) {
      expect(
        contrastRatio(token(lightTokens, name), background),
        `${name} / --color-bg`,
      ).toBeLessThanOrEqual(1.25);
    }
  });

  it('文字与语义色在蓝底上达到 WCAG AA（≥4.5:1）', () => {
    for (const [foreground, background] of LIGHT_TEXT_PAIRS) {
      expectContrast(foreground, background, 4.5);
    }
  });

  it('交互边界 ≥3:1，装饰描边 ≤1.6:1', () => {
    for (const [foreground, background] of LIGHT_BOUNDARY_PAIRS) {
      expectContrast(foreground, background, 3);
    }
    for (const [foreground, background] of LIGHT_DECORATIVE_PAIRS) {
      const ratio = contrastRatio(token(lightTokens, foreground), token(lightTokens, background));
      expect(ratio, `${foreground} / ${background}`).toBeLessThanOrEqual(1.6);
    }
  });
});

describe('2.3.0 首帧与旧暖色清理', () => {
  it('首帧兜底与浅色 --color-bg 完全一致，深色主题色为 v3 画布', () => {
    const background = token(lightTokens, '--color-bg');
    expect(background).toBe('#dbe8f2');
    expect(readWeb('src/lib/theme.ts')).toContain(`light: '${background}'`);
    expect(readWeb('public/theme-init.js')).toContain(`'${background}'`);
    expect(readWeb('index.html')).toContain(`background: ${background};`);
    expect(darkTokens.get('--color-bg')).toBe('#0a1220');
    expect(readWeb('src/lib/theme.ts')).toContain("dark: '#0a1220'");
    expect(readWeb('public/theme-init.js')).toContain("'#0a1220'");
    expect(readWeb('index.html')).toContain('<meta name="theme-color" content="#0a1220" />');
  });

  it('2.2.0 暖色大表面值全仓为 0，不用纯白作大表面', () => {
    const sources: Record<string, string> = {
      'tokens.css': tokensCss,
      'globals.css': globalsCss,
      'scene.css': sceneCss,
      'web/index.html': readWeb('index.html'),
      'web/public/theme-init.js': readWeb('public/theme-init.js'),
      'web/src/lib/theme.ts': readWeb('src/lib/theme.ts'),
    };
    for (const [label, source] of Object.entries(sources)) {
      for (const legacy of LEGACY_WARM) {
        expect(source.toLowerCase(), `${label} 残留旧暖色 ${legacy}`).not.toContain(legacy);
      }
    }
    for (const source of [tokensCss, globalsCss, sceneCss]) {
      expect(source.toLowerCase()).not.toContain('#ffffff');
    }
  });

  it('铜色全部清零（tokens/globals/scene/首帧），warn 琥珀只作语义色', () => {
    const sources: Record<string, string> = {
      'tokens.css': tokensCss,
      'globals.css': globalsCss,
      'scene.css': sceneCss,
      'web/index.html': readWeb('index.html'),
      'web/public/theme-init.js': readWeb('public/theme-init.js'),
      'web/src/lib/theme.ts': readWeb('src/lib/theme.ts'),
    };
    for (const [label, source] of Object.entries(sources)) {
      for (const copper of LEGACY_COPPER) {
        expect(source.toLowerCase(), `${label} 残留铜色 ${copper}`).not.toContain(copper);
      }
    }
    expect(tokensCss).toContain('--color-warn: #efc25c;');
  });
});

describe('2.3.0 圆角与特效 token', () => {
  it('圆角层级与特效 token / @theme 别名齐全', () => {
    expectAll(tokensCss, [
      '--radius-xs: 8px;',
      '--radius-sm: 10px;',
      '--radius-md: 12px;',
      '--radius-lg: 18px;',
      '--radius-xl: 20px;',
      '--radius-shell: 16px;',
      '--sd-border-card: var(--color-border);',
      '--color-border-soft: var(--sd-border-soft);',
      '--color-border-card: var(--sd-border-card);',
      '--color-halo: var(--sd-halo);',
      '--color-band: var(--sd-band);',
      '--color-band-strong: var(--sd-band-strong);',
      '--color-sheen: var(--sd-sheen);',
      '--color-spotlight: var(--sd-spotlight);',
      '--color-particle: var(--sd-particle);',
    ]);
    for (const tokenText of ['--sd-haze: transparent;', '--sd-sand: transparent;']) {
      expect(tokensCss).toContain(tokenText);
    }
    expect(tokensCss).toContain('--sd-glow: rgba(48, 110, 255, 0.1);');
    expect(tokensCss).toContain('--sd-sheen: rgba(255, 255, 255, 0.04);');
    expect(tokensCss).toMatch(/--sd-spotlight: transparent;/);
    expect(tokensCss).toMatch(/--sd-particle: transparent;/);
  });
});

describe('2.6.0 改版：旧环境特效移除 + 微过渡保留', () => {
  it('动效只动 transform / opacity，且 reduced-motion 全局关闭', () => {
    expect(globalsCss).toContain('@media (prefers-reduced-motion: reduce)');
    expectAll(globalsCss, [
      '.sd-page-enter',
      '.sd-pressable',
      '.sd-dialog-content',
      '.sd-skeleton',
    ]);
    expect(globalsCss).not.toMatch(/scroll-snap/);
    expect(sceneCss).toContain('.sd-card {');
    expect(sceneCss).toContain('.sd-card-actions {');
    for (const removed of ['sd-scene', 'sd-particles', 'sd-console-band', 'sd-scene-drift']) {
      expect(sceneCss, `旧特效 ${removed} 应移除`).not.toContain(removed);
    }
  });

  it('旧特效组件与测试文件已删除', () => {
    for (const file of [
      'src/components/effects/warm-particles.tsx',
      'src/components/effects/use-scene-effects.ts',
      'src/components/effects/scene-header.tsx',
    ]) {
      expect(existsSync(path.resolve(process.cwd(), 'web', file)), file).toBe(false);
      expect(existsSync(path.resolve(process.cwd(), file)), file).toBe(false);
    }
  });

  it('粒子/聚光两套主题均为 transparent，卡片样式不再消费旧固定高度', () => {
    for (const [theme, map] of [
      ['dark', darkTokens],
      ['light', lightTokens],
    ] as const) {
      expect(token(map, '--sd-particle'), `${theme} particle`).toBe('transparent');
      expect(token(map, '--sd-spotlight'), `${theme} spotlight`).toBe('transparent');
    }
    expect(sceneCss).not.toContain('--sd-card-h');
    expect(sceneCss).not.toContain('spotlight');
  });

  it('壳与登录页不再消费粒子/场景运行时', () => {
    const shell = readWeb('src/app/app-shell.tsx');
    const login = readWeb('src/pages/login/login-page.tsx');
    for (const source of [shell, login]) {
      expect(source).not.toContain('WarmParticles');
      expect(source).not.toContain('useSceneRuntime');
      expect(source).not.toContain('sd-scene');
    }
  });
});

describe('UI 整改静态契约（CSS P1/P2 与特效）', () => {
  const readDesign = () =>
    readFirst(
      [path.resolve(process.cwd(), 'DESIGN.md'), path.resolve(process.cwd(), '..', 'DESIGN.md')],
      'DESIGN.md',
    );

  it('--tap-min 由 Button/Switch 消费，桌面档位不变', () => {
    const button = readWeb('src/components/ui/button.tsx');
    const switchSource = readWeb('src/components/ui/switch.tsx');
    expect(tokensCss).toContain('--tap-min: 40px;');
    expect(button).toContain('max-lg:h-[var(--tap-min)]');
    expect(button).toContain('max-lg:w-[var(--tap-min)]');
    expect(button).not.toContain('max-lg:h-10');
    expect(switchSource).toContain('size-[var(--tap-min)]');
    expect(switchSource).not.toContain('size-10');
    expect(readDesign()).toContain('由 Button/Switch 消费');
    expect(readDesign()).not.toContain('当前 0 处消费');
  });

  it('内容列框承担 gutter：--layout-gutter 16 由 frame 内边距消费，旧 gutter 类已删除', () => {
    expectAll(tokensCss, [
      '--layout-gutter: 16px;',
      '--layout-gutter-md: 16px;',
      '--layout-gutter-sm: 16px;',
    ]);
    expect(globalsCss).not.toContain('.sd-page-gutter');
    expectAll(sceneCss, [
      '.sd-shell-content-frame {',
      'padding: calc(var(--layout-gutter) - 1px);',
      'padding-left: max(calc(var(--layout-gutter) - 1px), env(safe-area-inset-left, 0px));',
      'padding-right: max(calc(var(--layout-gutter) - 1px), env(safe-area-inset-right, 0px));',
    ]);
  });

  it('左操作组不收缩，卡片操作条高度走 token', () => {
    expect(sceneCss).toContain('.sd-card-actions-left {');
    expect(sceneCss).toContain('flex: 0 0 auto;');
    expect(sceneCss).toContain('flex: 0 0 var(--sd-card-actions-h);');
  });
});

/** 2.6.3 壳层基础几何 token 列表与旧 sticky 偏移删除。 */
function expectShellLayoutTokens(): void {
  expectAll(tokensCss, [
    '--layout-sidebar: 260px;',
    '--layout-rail: 76px;',
    '--layout-appbar: 64px;',
    '--layout-bottomnav: 64px;',
    '--layout-footer: 48px;',
    '--layout-footer-mobile: 56px;',
    '--layout-footer-mobile-max: 72px;',
    '--layout-content-max: 1600px;',
    '--layout-prose: 820px;',
    '--layout-search-w: 380px;',
    '--layout-shell-inset: 0px;',
    '--layout-shell-gap: 0px;',
    '--layout-shell-width: 0px;',
    '--layout-shell-body-top: 16px;',
    '--layout-shell-body-max: calc(',
    '--layout-shell-content-left: max(',
    '--layout-shell-content-right: max(',
    '--layout-nav-item: 44px;',
    '--layout-nav-icon: 34px;',
    '--layout-brand-pill: 44px;',
    '--layout-brand-pill-mobile: 36px;',
    '--layout-auth-card: 440px;',
    '--layout-auth-card-setup: 480px;',
    '--layout-auth-halo: 760px;',
  ]);
  // 2.6.3：子页 sticky 头相对框内滚动容器 top 0，旧视口偏移 token 删除。
  expect(tokensCss).not.toContain('--layout-sticky-top');
  expect(tokensCss.slice(tokensCss.indexOf('--toast-offset'))).toContain(
    'var(--layout-footer-mobile-max)',
  );
}

/** 旧会话标签条/壳层组合 token 不得回流；编辑器专属宽度已删除。 */
function expectShellWidthTokens(): void {
  for (const removed of [
    '--layout-tabbar',
    '--layout-tabs-pill',
    '--z-tabs',
    '--layout-shell:',
    '--layout-shell-top',
    '--layout-shell-bottom',
    '--layout-shell-radius',
    '--layout-shell-pad',
  ]) {
    expect(tokensCss, removed).not.toContain(removed);
  }
  // body-max = inset×2 + width + gap + 内容最大宽；编辑器与列表共用同一上限。
  expect(tokensCss).toContain(
    'var(--layout-shell-inset) * 2 + var(--layout-shell-width) + var(--layout-shell-gap) +\n      var(--layout-content-max)',
  );
  expect(tokensCss).not.toContain(":root[data-shell-editor='true']");
  expect(tokensCss).not.toContain('--layout-editor-max');
  const desktop = tokensCss.slice(tokensCss.indexOf('@media (width >= 900px)'));
  expect(desktop).toContain('--layout-shell-inset: 16px;');
  expect(desktop).toContain('--layout-shell-gap: 12px;');
  expect(desktop).toContain('--layout-shell-width: var(--layout-rail);');
  expect(desktop).not.toContain('--layout-tabbar');
  // ≥1200 默认展开 260、data-sidebar=rail 收起 76。
  expect(tokensCss).toContain('--layout-shell-width: var(--layout-sidebar);');
  expect(tokensCss).toContain(":root[data-sidebar='rail']");
}

describe('2.6.1 壳与卡片几何 v4（居中双栏，无会话标签条）', () => {
  it('壳层：卡宽 260/76、inset 16/24、gap 12、body-top 16、body-max 与移动页脚上限', () => {
    expectShellLayoutTokens();
    expectShellWidthTokens();
  });
});

describe('2.6.1 壳层 CSS v4（居中 body/frame、固定内容框、容器查询 290）', () => {
  it('壳层 CSS：居中 body/frame，菜单卡固定行内，内容框裁剪 + 唯一内部滚动容器', () => {
    expect(sceneCss).toContain('.sd-shell-body');
    expect(sceneCss).toContain('.sd-shell-frame');
    const body = sceneCss.slice(
      sceneCss.indexOf('.sd-shell-body'),
      sceneCss.indexOf('.sd-shell-frame'),
    );
    expect(body).toContain('flex: 1 1 auto;');
    expect(body).toContain('min-height: 0;');
    const card = sceneCss.slice(sceneCss.indexOf('.sd-shell-card'));
    // 2.6.3：固定壳层行内卡，不再依赖 sticky；高度公式保留。
    expect(card).not.toContain('position: sticky;');
    expect(card).not.toContain('position: fixed;');
    expect(card).toContain('align-self: flex-start;');
    expect(card).toContain(
      '100dvh - var(--layout-appbar) - var(--layout-shell-body-top) - var(--layout-footer) -',
    );
    const frame = sceneCss.slice(
      sceneCss.indexOf('.sd-shell-content-frame {'),
      sceneCss.indexOf('.sd-shell-scroll {'),
    );
    expect(frame).toContain('min-height: 0;');
    expect(frame).toContain('overflow: hidden;');
    expect(sceneCss).toContain('.sd-shell-scroll {');
    expect(sceneCss).toContain('overflow-y: auto;');
    expect(sceneCss).toContain('overflow-x: hidden;');
    expect(sceneCss).toContain('overscroll-behavior: contain;');
    expect(sceneCss).toContain('scrollbar-gutter: stable;');
    expect(sceneCss).toContain(
      'scroll-padding-block-start: calc(var(--layout-appbar) + var(--space-2));',
    );
    expect(sceneCss).toContain('margin-inline: calc(-1 * var(--space-1));');
    expect(sceneCss).toContain('padding-inline: var(--space-1);');
    expect(sceneCss).toContain('.sd-shell-scroll > .sd-page-enter {');
    expect(sceneCss).toContain('min-height: 100%;');
    // 不隐藏滚动条；焦点环画在框外缘。
    expect(sceneCss).not.toContain('scrollbar-width: none');
    expect(globalsCss).toContain("main:focus-visible > [data-testid='shell-content-frame']");
    // 2026-11-30 界面批：事实区固定 3 等分，容器查询只用于窄卡降 padding。
    expect(sceneCss).toContain('@container (width < 260px)');
    expect(sceneCss).not.toContain('@container (width >= 290px)');
    expect(sceneCss).not.toContain(':has(> div:nth-child(3))');
  });
});

describe('2.6.0 壳层材质与菜单 token v3（02-ui §15.2.3/§15.4）', () => {
  it('菜单/品牌/圆角/材质 token 齐全', () => {
    expectAll(tokensCss, [
      '--text-nav: 14px;',
      '--text-nav-group: 11px;',
      '--text-brand-sub: 10px;',
      '--radius-shell: 16px;',
      '--shadow-shell: 0 24px 80px rgba(0, 0, 0, 0.38), inset 0 1px 0 rgba(255, 255, 255, 0.06);',
      '--shadow-panel-deep: 0 28px 80px rgba(0, 0, 0, 0.38);',
      '--sd-shell-blur: 18px;',
      '--sd-chrome-blur: 12px;',
      '--sd-nav-active-bg: linear-gradient(100deg, rgba(26, 73, 98, 0.65), rgba(15, 29, 50, 0.68));',
      '--sd-panel-bg: linear-gradient(',
      '--sd-inner-radius: 10px;',
      '--text-nav: var(--text-nav);',
      '--text-nav-group: var(--text-nav-group);',
      '--text-brand-sub: var(--text-brand-sub);',
      '--radius-shell: var(--radius-shell);',
      '--shadow-shell: var(--shadow-shell);',
      '--shadow-panel-deep: var(--shadow-panel-deep);',
    ]);
    expect(sceneCss).toContain('.sd-shell-card');
    expect(sceneCss).toContain('.sd-chrome');
    expect(sceneCss).toContain('.sd-nav-item');
    expect(sceneCss).toContain('.sd-panel');
    expect(sceneCss).toContain('.sd-inner');
    expect(sceneCss).toContain('.sd-stat-tile');
    expect(sceneCss).toContain('@supports not ((backdrop-filter: blur(1px))');
  });

  it('侧栏 8 色 token 两套主题齐全且文字对比达标', () => {
    for (const name of [
      '--color-sidebar-bg',
      '--color-sidebar-border',
      '--color-sidebar-text',
      '--color-sidebar-muted',
      '--color-sidebar-hover',
      '--color-sidebar-active',
      '--color-sidebar-active-text',
      '--color-sidebar-accent',
    ]) {
      expect(darkTokens.has(name), `dark ${name}`).toBe(true);
      expect(lightTokens.has(name), `light ${name}`).toBe(true);
    }
    expect(contrastRatio('#c9d6e5', '#08101e')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#7b8ea6', '#08101e')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#223448', '#f7fcff')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#546a80', '#f7fcff')).toBeGreaterThanOrEqual(4.5);
  });
});

describe('2.6.0 字号/控件/阴影 token v2', () => {
  it('字号阶梯 v2：meta 13 / hint 12 / body 15 / body-lg 16 / H1 30→34 / H2 22', () => {
    expectAll(tokensCss, [
      '--text-meta: 13px;',
      '--text-meta-line: 1.4;',
      '--text-hint: 12px;',
      '--text-hint-line: 1.4;',
      '--text-label: 13px;',
      '--text-label-line: 1.45;',
      '--text-body: 15px;',
      '--text-body-line: 1.6;',
      '--text-body-lg: 16px;',
      '--text-body-lg-line: 1.55;',
      '--text-title-sm: 18px;',
      '--text-title: 22px;',
      '--text-title-lg: 30px;',
      '--text-display: 32px;',
      '--text-code: 13px;',
      '--text-hint: var(--text-hint);',
      '--shadow-card: var(--shadow-card);',
      '--shadow-card-hover: var(--shadow-card-hover);',
    ]);
    const wide = tokensCss.slice(tokensCss.indexOf('@media (width >= 1200px)'));
    expect(wide).toContain('--text-title-lg: 34px;');
    expect(wide).toContain('--text-display: 36px;');
  });

  it('卡片自动高度：最小高 260/280、内边距 16/24、间距 16/24、操作条 48', () => {
    expectAll(tokensCss, [
      '--sd-card-min-h: 260px;',
      '--sd-card-pad: 16px;',
      '--sd-card-gap: 16px;',
      '--sd-card-actions-h: 48px;',
    ]);
    const md = tokensCss.slice(tokensCss.indexOf('@media (width >= 720px)'));
    expect(md).toContain('--sd-card-min-h: 280px;');
    expect(md).toContain('--sd-card-pad: 24px;');
    expect(md).toContain('--sd-card-gap: 24px;');
  });

  it('控件 v3：32/36/44/44；面板/弹窗/壳层阴影分层齐全', () => {
    expectAll(tokensCss, [
      '--control-sm: 32px;',
      '--control-md: 36px;',
      '--control-lg: 44px;',
      '--control-mobile: 44px;',
      '--shadow-card:',
      '--shadow-card-hover:',
      '--shadow-panel: inset 0 1px 0 rgba(236, 245, 255, 0.05), 0 1px 2px rgba(0, 0, 0, 0.45);',
      '--shadow-modal: 0 32px 88px rgba(0, 0, 0, 0.7);',
      '--shadow-shell:',
      '--shadow-panel-deep:',
    ]);
  });
});

describe('2026-11-29 返工：统计 tile 等高（用户反馈）', () => {
  it('390/720 最小高 token 单一来源、只兜底不裁剪', () => {
    expectAll(tokensCss, ['--stat-tile-min-h: 87px;']);
    const md = tokensCss.slice(tokensCss.indexOf('@media (width >= 720px)'));
    expect(md).toContain('--stat-tile-min-h: 103px;');
    // 几何与主题无关：只在 :root 定义；浅色主题不得另写一套（避免高特异性覆盖 720 断点）。
    expect(token(darkTokens, '--stat-tile-min-h')).toBe('87px');
    expect(lightTokens.has('--stat-tile-min-h')).toBe(false);
    const tile = sceneCss.slice(
      sceneCss.indexOf('.sd-stat-tile {'),
      sceneCss.indexOf('.sd-stat-tile::before'),
    );
    expect(tile).toContain('min-height: var(--stat-tile-min-h);');
    // 只用 min-height 兜底，禁止硬 height + overflow 裁剪 label/数值/hint。
    expect(tile).not.toMatch(/(?<!min-)height:/);
  });
});

/** 取 scene.css 中带缩进的选择器块（含 @layer/@media 内规则）。 */
function sceneBlockOf(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const block = sceneCss.match(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\n\\s*\\}`))?.[1];
  if (!block) throw new Error(`scene.css 缺少 ${selector} 块`);
  return block;
}

describe('2.6.6 内容列框（与菜单卡同卡）', () => {
  it('深/浅两套内容框材质 token 齐全，圆角走壳面板档 radius-lg', () => {
    expect(token(darkTokens, '--sd-content-bg')).toBe('rgba(10, 21, 36, 0.6)');
    expect(token(darkTokens, '--sd-content-border')).toBe('rgba(115, 145, 190, 0.22)');
    expect(token(darkTokens, '--sd-content-shadow')).toBe(
      '0 18px 48px rgba(0, 0, 0, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.04)',
    );
    expect(token(darkTokens, '--sd-content-solid')).toBe('#0a1422');
    expect(token(darkTokens, '--sd-content-radius')).toBe('var(--radius-lg)');
    expect(token(lightTokens, '--sd-content-bg')).toBe('rgba(245, 251, 255, 0.6)');
    expect(token(lightTokens, '--sd-content-border')).toBe('rgba(80, 115, 150, 0.24)');
    expect(token(lightTokens, '--sd-content-shadow')).toBe(
      '0 16px 40px rgba(15, 32, 52, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.6)',
    );
    expect(token(lightTokens, '--sd-content-solid')).toBe('#ebf3fa');
    // 圆角与主题无关，只在 :root 声明一次。
    expect(tokensCss).toContain('--sd-content-radius: var(--radius-lg);');
  });
});

describe('2.6.6/2.6.3 内容列框几何与玻璃降级', () => {
  it('frame 几何/材质齐全：固定高度、裁圆角、不产生定位/变换', () => {
    const block = sceneBlockOf('.sd-shell-content-frame');
    expectAll(block, [
      'display: flex;',
      'flex-direction: column;',
      'flex: 1 1 auto;',
      'min-width: 0;',
      'min-height: 0;',
      'overflow: hidden;',
      'margin-bottom: var(--layout-gutter);',
      'border: 1px solid var(--sd-content-border);',
      'border-radius: var(--sd-content-radius);',
      'background: var(--sd-content-bg);',
      'box-shadow: var(--sd-content-shadow);',
      'backdrop-filter: blur(var(--sd-shell-blur));',
    ]);
    expect(block).not.toMatch(/position\s*:|z-index|transform|contain:/i);
    // React 只给 max-w 类，宽度靠 flex stretch；不得出现 w-full/mx-auto 导致移动横滚。
    const shell = readWeb('src/app/app-shell.tsx');
    expect(shell).toContain('data-testid="shell-content-frame"');
    expect(shell).toContain('sd-shell-content-frame');
    expect(shell).toContain('data-testid="shell-content-scroll"');
    expect(shell).toContain('sd-shell-scroll');
    expect(shell).toContain('max-w-[var(--layout-content-max)]');
    expect(shell).not.toContain('max-w-[var(--layout-editor-max)]');
    expect(shell).not.toContain('data-shell-editor');
    expect(shell).not.toContain('sd-page-gutter');
    expect(shell).not.toContain('w-full flex-1 flex-col py-4');
  });

  it('<900 移动：外留 8 + 内边距 7（+1 边框 = 内容仍从 16 开始）', () => {
    const mobile = sceneCss.match(/@media \(width < 900px\) \{([\s\S]*?)\n {2}\}/)?.[1] ?? '';
    expectAll(mobile, [
      '.sd-shell-content-frame {',
      'width: auto;',
      'margin: 0 var(--space-2) var(--space-2);',
      'padding-top: calc(var(--layout-gutter) - 1px);',
      'padding-bottom: calc(var(--layout-gutter) - 1px);',
      'padding-left: max(calc(var(--space-2) - 1px), env(safe-area-inset-left, 0px));',
      'padding-right: max(calc(var(--space-2) - 1px), env(safe-area-inset-right, 0px));',
    ]);
  });

  it('不支持 backdrop-filter 时用 --sd-content-solid 实底降级', () => {
    const supports = sceneCss.slice(
      sceneCss.indexOf('@supports not ((backdrop-filter: blur(1px))'),
    );
    expect(supports).toContain('.sd-shell-content-frame {');
    expect(supports).toContain('background: var(--sd-content-solid);');
    expect(supports).toContain('backdrop-filter: none;');
  });
});

describe('2.6.5 品牌字标与画布 token', () => {
  it('深色画布与 --sd-scene-base 同步为 #0a1220，浅色画布不变', () => {
    expect(darkTokens.get('--sd-scene-base')).toBe('#0a1220');
    expect(lightTokens.get('--color-bg')).toBe('#dbe8f2');
    expect(lightTokens.get('--sd-scene-base')).toBe('#dbe8f2');
  });

  it('字标字号与渐变 token 两套主题齐全，深底品牌面有 data-tone 回指', () => {
    expectAll(tokensCss, [
      '--text-wordmark-xs: 13px;',
      '--text-wordmark-sm: 14px;',
      '--text-wordmark-md: 15px;',
      '--text-wordmark-lg: 18px;',
      '--text-wordmark-xl: 20px;',
      '--text-wordmark-2xl: 30px;',
      '--tracking-wordmark: -0.02em;',
      '--sd-wordmark-dark-sub-from: #5ee7ff;',
      '--sd-wordmark-dark-sub-to: #5c9cff;',
      '--sd-wordmark-dark-deck-from: #5c9cff;',
      '--sd-wordmark-dark-deck-to: #b49bff;',
      '--sd-wordmark-light-sub-from: #00566a;',
      '--sd-wordmark-light-sub-to: #1b46c8;',
      '--sd-wordmark-light-deck-from: #1b46c8;',
      '--sd-wordmark-light-deck-to: #5b21b6;',
      "[data-tone='dark'] {",
    ]);
    expect(darkTokens.get('--sd-wordmark-sub-from')).toBe('var(--sd-wordmark-dark-sub-from)');
    expect(darkTokens.get('--sd-wordmark-deck-to')).toBe('var(--sd-wordmark-dark-deck-to)');
    expect(lightTokens.get('--sd-wordmark-sub-from')).toBe('var(--sd-wordmark-light-sub-from)');
    expect(lightTokens.get('--sd-wordmark-deck-to')).toBe('var(--sd-wordmark-light-deck-to)');
  });

  it('首帧 index.html：标题/描述/应用名/图标/theme-color 同步为 subdeck 品牌', () => {
    const html = readWeb('index.html');
    expect(html).toContain('<title>subdeck</title>');
    expect(html).toContain('<meta name="application-name" content="subdeck" />');
    expect(html).toContain(
      '<meta name="description" content="subdeck：自托管订阅聚合、规则与 AI 网关管理台。" />',
    );
    expect(html).toContain('<meta name="theme-color" content="#0a1220" />');
    expect(html).toContain('<link rel="icon" type="image/svg+xml" href="%BASE_URL%favicon.svg"');
    expect(html).toContain('src="%BASE_URL%favicon.svg"');
    expect(html).toContain('正在启动 subdeck');
    expect(html).not.toContain('boot-mark');
    expect(html).not.toContain('订阅控制台');
    expect(html).not.toContain('SUB-DECK');
  });
});
