import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * 2.6.5 品牌字标契约（02-ui §1–§2 / AC-03）：
 * 色值只在 tokens.css 定稿，这里按实际底色计算对比度，不在组件里写死颜色。
 */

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

const tokensCss = readStyle('tokens.css');
const globalsCss = readStyle('globals.css');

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

// 源色阶写在 :root（与主题无关）；使用层 token 深色在 :root、浅色在 light 块覆盖。
const rootTokens = declarations(blockOf(tokensCss, ':root'));
const lightTokens = declarations(blockOf(tokensCss, ":root[data-theme='light']"));

function token(map: Map<string, string>, name: string): string {
  const value = map.get(name);
  if (!value) throw new Error(`缺少 token ${name}`);
  return value;
}

function hexToRgb(hex: string): [number, number, number] {
  const raw = hex.replace('#', '').trim();
  if (!/^[0-9a-f]{6}$/i.test(raw)) throw new Error(`不是 6 位 hex：${hex}`);
  return [0, 2, 4].map((index) => Number.parseInt(raw.slice(index, index + 2), 16)) as [
    number,
    number,
    number,
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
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

// 02-ui §2.3：各品牌面最差底色（顶栏胶囊叠加后、画布、登录品牌面板）。
const DARK_SURFACES = { pill: '#0c2735', canvas: '#0a1220', panel: '#0a1f2e' } as const;
const LIGHT_SURFACES = { pill: '#c6dae5', canvas: '#dbe8f2', panel: '#f0f8ff' } as const;

describe('字标渐变色标（02-ui §2.1）', () => {
  it('深色：cyan→blue 的 sub、blue→purple 的 deck，端点值按 02 定稿', () => {
    expect(token(rootTokens, '--sd-wordmark-dark-sub-from')).toBe('#5ee7ff');
    expect(token(rootTokens, '--sd-wordmark-dark-sub-to')).toBe('#5c9cff');
    expect(token(rootTokens, '--sd-wordmark-dark-deck-from')).toBe('#5c9cff');
    expect(token(rootTokens, '--sd-wordmark-dark-deck-to')).toBe('#b49bff');
    expect(token(rootTokens, '--sd-wordmark-sub-from')).toBe('var(--sd-wordmark-dark-sub-from)');
    expect(token(rootTokens, '--sd-wordmark-deck-to')).toBe('var(--sd-wordmark-dark-deck-to)');
  });

  it('浅色：压深的 dark cyan→blue / blue→purple，使用层覆盖为 light 源色阶', () => {
    expect(token(rootTokens, '--sd-wordmark-light-sub-from')).toBe('#00566a');
    expect(token(rootTokens, '--sd-wordmark-light-sub-to')).toBe('#1b46c8');
    expect(token(rootTokens, '--sd-wordmark-light-deck-from')).toBe('#1b46c8');
    expect(token(rootTokens, '--sd-wordmark-light-deck-to')).toBe('#5b21b6');
    expect(token(lightTokens, '--sd-wordmark-sub-from')).toBe('var(--sd-wordmark-light-sub-from)');
    expect(token(lightTokens, '--sd-wordmark-deck-to')).toBe('var(--sd-wordmark-light-deck-to)');
  });

  it('sub 与 deck 两段色域不同（不是整词单色）', () => {
    expect(token(rootTokens, '--sd-wordmark-sub-from')).not.toBe(
      token(rootTokens, '--sd-wordmark-deck-to'),
    );
    expect(token(lightTokens, '--sd-wordmark-sub-from')).not.toBe(
      token(lightTokens, '--sd-wordmark-deck-to'),
    );
  });

  it('data-tone="dark" 把使用层指回深色源色阶（登录深底品牌面不随主题）', () => {
    const tone = blockOf(tokensCss, "[data-tone='dark']");
    expect(tone).toContain('--sd-wordmark-sub-from: var(--sd-wordmark-dark-sub-from);');
    expect(tone).toContain('--sd-wordmark-deck-to: var(--sd-wordmark-dark-deck-to);');
  });
});

describe('字标对比度 ≥4.5:1（AC-03）', () => {
  const darkStops = () => [
    token(rootTokens, '--sd-wordmark-dark-sub-from'),
    token(rootTokens, '--sd-wordmark-dark-sub-to'),
    token(rootTokens, '--sd-wordmark-dark-deck-to'),
  ];
  const lightStops = () => [
    token(rootTokens, '--sd-wordmark-light-sub-from'),
    token(rootTokens, '--sd-wordmark-light-sub-to'),
    token(rootTokens, '--sd-wordmark-light-deck-to'),
  ];

  it('深色顶栏胶囊 / 画布 / 登录品牌面板', () => {
    for (const [surfaceName, surface] of Object.entries(DARK_SURFACES)) {
      for (const stop of darkStops()) {
        expect(
          contrastRatio(stop, surface),
          `${stop} / ${surfaceName} ${surface}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('浅色顶栏胶囊 / 页脚与画布 / 关于与错误面板', () => {
    for (const [surfaceName, surface] of Object.entries(LIGHT_SURFACES)) {
      for (const stop of lightStops()) {
        expect(
          contrastRatio(stop, surface),
          `${stop} / ${surfaceName} ${surface}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('浅色不用低对比亮青（sub 起点相对画布明显深于 4.5:1 下限）', () => {
    expect(contrastRatio(token(rootTokens, '--sd-wordmark-light-sub-from'), '#dbe8f2')).toBeCloseTo(
      6.63,
      1,
    );
  });
});

describe('字标样式契约（02-ui §1.3 / §6.1）', () => {
  it('.sd-wordmark 单行、不压缩、真实文本尺寸走 data-size', () => {
    const block = blockOf(globalsCss, '.sd-wordmark');
    expect(block).toContain('white-space: nowrap;');
    expect(block).toContain('flex: 0 0 auto;');
    expect(block).toContain('font-family: var(--font-sans);');
    expect(block).toContain('letter-spacing: var(--tracking-wordmark);');
    for (const [size, value] of [
      ['xs', '13px'],
      ['sm', '14px'],
      ['md', '15px'],
      ['lg', '18px'],
      ['xl', '20px'],
      ['2xl', '30px'],
    ] as const) {
      expect(globalsCss, size).toContain(
        `.sd-wordmark[data-size='${size}'] {\n  font-size: var(--text-wordmark-${size});`,
      );
      expect(tokensCss).toContain(`--text-wordmark-${size}: ${value};`);
    }
  });

  it('两段各自线性渐变，background-clip 降级为段末实色', () => {
    expect(globalsCss).toContain(
      'background-image: linear-gradient(\n      90deg,\n      var(--sd-wordmark-sub-from),\n      var(--sd-wordmark-sub-to)\n    );',
    );
    expect(globalsCss).toContain(
      'background-image: linear-gradient(\n      90deg,\n      var(--sd-wordmark-deck-from),\n      var(--sd-wordmark-deck-to)\n    );',
    );
    expect(globalsCss).toContain(
      '@supports ((background-clip: text) or (-webkit-background-clip: text))',
    );
    expect(globalsCss).toContain('.sd-wordmark-sub::selection,');
    expect(globalsCss).toContain('-webkit-text-fill-color: var(--color-text);');
    expect(globalsCss).toContain('@media (forced-colors: active)');
    expect(globalsCss).toContain('color: CanvasText;');
  });
});
