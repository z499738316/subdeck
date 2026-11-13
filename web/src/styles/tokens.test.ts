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
  '--color-bg: #0e1013;',
  '--color-surface: #15181c;',
  '--color-surface-raised: #1c2025;',
  '--color-surface-sunken: #090b0d;',
  '--color-border: #717b86;',
  '--color-text: #eceef0;',
  '--color-accent: #e2915f;',
  '--color-info: #7cb7e8;',
  '--color-success: #63d29a;',
  '--color-warn: #efc25c;',
  '--color-danger: #f2777f;',
  '--color-on-danger: #1b120c;',
];

const LIGHT_EXPECTED = [
  '--color-bg: #dfeaf6;',
  '--color-bg-grid: rgba(64, 98, 132, 0.05);',
  '--color-surface: #e9f1f9;',
  '--color-surface-raised: #eef4fb;',
  '--color-surface-sunken: #d4e2ef;',
  '--color-surface-hover: #dbe8f5;',
  '--color-surface-active: #d0dfee;',
  '--color-border: #647d94;',
  '--color-border-strong: #c3d0dd;',
  '--color-border-control: #5d748b;',
  '--color-border-control-hover: #46596d;',
  '--color-text: #17222e;',
  '--color-text-soft: #2b3a4a;',
  '--color-muted: #43566b;',
  '--color-dim: #4b6176;',
  '--color-accent: #1f5c96;',
  '--color-accent-fill: #1f5c96;',
  '--color-accent-strong: #174a7a;',
  '--color-on-accent: #f4f9ff;',
  '--color-on-danger: #f4f9ff;',
  '--color-accent-soft: rgba(31, 92, 150, 0.09);',
  '--color-accent-border: #4d7aa8;',
  '--color-info: #0b6b70;',
  '--color-success: #176743;',
  '--color-warn: #7a5200;',
  '--color-danger: #ae1f2d;',
  '--color-danger-strong: #8d1622;',
  '--color-info-soft: rgba(11, 107, 112, 0.1);',
  '--color-focus: #174a7a;',
  '--color-focus-on-accent: #f4f9ff;',
  '--color-overlay: rgba(16, 28, 42, 0.38);',
  '--color-selection: rgba(31, 92, 150, 0.2);',
  '--color-code-bg: #dde9f5;',
  '--color-code-text: #17222e;',
  '--color-code-gutter: #4b6176;',
  '--color-code-active: rgba(31, 92, 150, 0.07);',
  '--color-scrollbar: #6b8199;',
  '--color-scrollbar-hover: #4f657b;',
  '--color-brand-bg: #0f1a26;',
  '--color-brand-text: #eef4fa;',
  '--color-brand-accent: #8fc2ea;',
  '--color-chart-1: #1f5c96;',
  '--color-chart-2: #0b6b70;',
  '--color-chart-4: #4a4fa3;',
  '--color-chart-5: #7a4b8f;',
  '--color-chart-6: #a3243a;',
  '--color-chart-7: #5c6b7a;',
  '--color-chart-8: #8f7ac0;',
  '--color-chart-grid: rgba(31, 60, 92, 0.1);',
  '--color-chart-axis: #43566b;',
  '--color-syntax-key: #1d4f8a;',
  '--color-syntax-string: #0b6475;',
  '--color-syntax-number: #6b4fa8;',
  '--color-syntax-literal: #9a2f5f;',
  '--color-syntax-comment: #4b6176;',
  '--color-syntax-punct: #2b3a4a;',
];

const LIGHT_AMBIENT = [
  '--sd-border-soft: #cfdce9;',
  '--sd-border-card: #c3d2e2;',
  '--sd-halo: rgba(50, 115, 190, 0.15);',
  '--sd-glow: rgba(206, 229, 252, 0.55);',
  '--sd-haze: rgba(110, 155, 205, 0.1);',
  '--sd-sand: rgba(224, 240, 255, 0.32);',
  '--sd-scene-base: #dfeaf6;',
  '--sd-scene-top: #ecf4fb;',
  '--sd-band: rgba(232, 242, 252, 0.35);',
  '--sd-band-strong: rgba(206, 223, 239, 0.85);',
  '--sd-sheen: rgba(240, 248, 255, 0.3);',
  '--sd-spotlight: rgba(205, 230, 255, 0.12);',
  '--sd-particle: rgba(40, 96, 160, 0.22);',
  '--shadow-pop: 0 10px 28px rgba(20, 40, 64, 0.12), 0 2px 6px rgba(20, 40, 64, 0.07);',
  '--shadow-inset: inset 0 1px 2px rgba(23, 42, 64, 0.06);',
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

  it('深色保持石墨黑 + 铜色，浅色强调色为钢蓝', () => {
    for (const legacy of ['#c9f75f', '#dcff86', '#2f6b1f', '#245616']) {
      expect(tokensCss.toLowerCase()).not.toContain(legacy);
    }
    expect(tokensCss).toContain('--color-accent: #e2915f;');
    expect(tokensCss).toContain('--color-accent-strong: #f3b58f;');
    expect(tokensCss).toContain('--color-accent-soft: rgba(226, 145, 95, 0.12);');
    expect(tokensCss).toContain('--color-accent: #1f5c96;');
    expect(tokensCss).toContain('--color-accent-strong: #174a7a;');
    expect(tokensCss).toContain('--color-accent-soft: rgba(31, 92, 150, 0.09);');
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

describe('深色主题零变化', () => {
  it('深色 :root 保留 60 个 --color-* token，关键值不变', () => {
    const darkColorTokens = [...darkTokens.keys()].filter((name) => name.startsWith('--color-'));
    expect(darkColorTokens).toHaveLength(60);
    expectAll(tokensCss, DARK_EXPECTED);
    expect(darkTokens.get('--color-bg')).toBe('#0e1013');
    expect(darkTokens.get('--color-border')).toBe('#717b86');
    expect(darkTokens.get('--color-accent')).toBe('#e2915f');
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
  it('表面 / 文字 / 边框 / 强调 / 状态 / 代码 / 图表 token 为钢蓝色板', () => {
    expectAll(tokensCss, LIGHT_EXPECTED);
  });

  it('浅色氛围层与阴影全部冷调化', () => {
    expectAll(tokensCss, LIGHT_AMBIENT);
  });
});

describe('2.3.0 浅色冷调与对比度契约', () => {
  it('四个大表面：B−R≥8、G>R、H 195–265°、相对亮度 ≤0.92', () => {
    for (const name of LIGHT_SURFACES) {
      const rgb = hexToRgb(token(lightTokens, name));
      expect(rgb[2] - rgb[0], `${name} B−R`).toBeGreaterThanOrEqual(8);
      expect(rgb[1], `${name} G>R`).toBeGreaterThan(rgb[0]);
      const hue = hueOf(rgb);
      expect(hue, `${name} H`).toBeGreaterThanOrEqual(195);
      expect(hue, `${name} H`).toBeLessThanOrEqual(265);
      expect(relativeLuminance(rgb), `${name} 相对亮度`).toBeLessThanOrEqual(0.92);
    }
  });

  it('分层靠色相而非亮度：三个表面与页面底对比度 ≤1.15', () => {
    const background = token(lightTokens, '--color-bg');
    for (const name of LIGHT_SURFACES.slice(1)) {
      expect(
        contrastRatio(token(lightTokens, name), background),
        `${name} / --color-bg`,
      ).toBeLessThanOrEqual(1.15);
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
  it('首帧兜底与浅色 --color-bg 完全一致，深色主题色不变', () => {
    const background = token(lightTokens, '--color-bg');
    expect(background).toBe('#dfeaf6');
    expect(readWeb('src/lib/theme.ts')).toContain(`light: '${background}'`);
    expect(readWeb('public/theme-init.js')).toContain(`'${background}'`);
    expect(readWeb('index.html')).toContain(`background: ${background};`);
    expect(darkTokens.get('--color-bg')).toBe('#0e1013');
    expect(readWeb('public/theme-init.js')).toContain("'#0e1013'");
    expect(readWeb('index.html')).toContain('<meta name="theme-color" content="#0e1013" />');
  });

  it('2.2.0 暖色大表面值全仓为 0，不用纯白作大表面', () => {
    const sources: Record<string, string> = {
      'tokens.css': tokensCss,
      'globals.css': globalsCss,
      'scene.css': sceneCss,
      'web/index.html': readWeb('index.html'),
      'web/public/theme-init.js': readWeb('public/theme-init.js'),
      'web/src/lib/theme.ts': readWeb('src/lib/theme.ts'),
      'web/src/components/effects/warm-particles.tsx': readWeb(
        'src/components/effects/warm-particles.tsx',
      ),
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
});

describe('2.3.0 圆角与特效 token', () => {
  it('圆角层级与特效 token / @theme 别名齐全', () => {
    expectAll(tokensCss, [
      '--radius-xs: 6px;',
      '--radius-sm: 8px;',
      '--radius-md: 12px;',
      '--radius-lg: 14px;',
      '--radius-xl: 18px;',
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
    for (const tokenText of ['--sd-glow: transparent;', '--sd-haze: transparent;']) {
      expect(tokensCss).toContain(tokenText);
    }
    expect(tokensCss).toMatch(/--sd-sheen: transparent;/);
    expect(tokensCss).toMatch(/--sd-spotlight: transparent;/);
    expect(tokensCss).toMatch(/--sd-particle: transparent;/);
  });
});

describe('2.3.0 特效降级契约', () => {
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

  it('页面 gutter 与安全区取大值，断点值保持 16/24/32', () => {
    expectAll(globalsCss, [
      '.sd-page-gutter',
      'padding-left: max(var(--layout-gutter-sm), env(safe-area-inset-left, 0px));',
      'padding-right: max(var(--layout-gutter-sm), env(safe-area-inset-right, 0px));',
      '@media (width >= 720px)',
      '@media (width >= 1200px)',
    ]);
  });

  it('深色 CSS 兜底、聚光变量开关与左操作组不收缩', () => {
    expect(sceneCss).toContain(":root[data-theme='dark'] .sd-particles");
    expect(sceneCss).toContain('display: none;');
    expect(sceneCss).toContain('opacity: var(--sd-spot-on, 0);');
    expect(sceneCss).toContain('.sd-card-actions-left {');
    expect(sceneCss).toContain('flex: 0 0 auto;');
  });

  it('粒子颜色运行时唯一来源 --sd-particle', () => {
    const source = readWeb('src/components/effects/warm-particles.tsx');
    expect(source).toContain("getPropertyValue('--sd-particle')");
    expect(source).not.toContain('--color-particle');
    expect(source).toContain('const MAX_PARTICLES = 48;');
    expect(source).toContain('random(0.9, 2.4)');
    expect(source).toContain('random(0.25, 0.75)');
  });

  it('聚光选择器只匹配卡片且排除根元素', () => {
    const source = readWeb('src/components/effects/use-scene-effects.ts');
    expect(source).toContain('const SPOTLIGHT_SELECTOR = \'[data-sd-spotlight="true"]\';');
    expect(source).toContain('card !== root');
    expect(source).toContain("root.dataset.sdMotion = 'static';");
    expect(source).toContain("root.dataset.sdSpotlight = 'off';");
  });
});
