import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BrandLogo, BrandWordmark, type BrandLogoSize, type BrandWordmarkSize } from './brand';

/*
 * 品牌组件契约（2.6.5 / 02-ui §1.2–1.3）：
 * 图形只引用同一 favicon.svg；字标是真实文本 subdeck，两段之间无空白文本节点。
 */

const LOGO_CASES: Array<[BrandLogoSize, number, string]> = [
  ['2xs', 20, 'size-5'],
  ['xs', 24, 'size-6'],
  ['sm', 28, 'size-7'],
  ['md', 32, 'size-8'],
  ['lg', 40, 'size-10'],
];

const WORDMARK_SIZES: BrandWordmarkSize[] = ['xs', 'sm', 'md', 'lg', 'xl', '2xl'];

describe('BrandLogo', () => {
  it.each(LOGO_CASES)('%s → %ipx 固定宽高、同源 favicon、装饰性', (size, px, box) => {
    const { container } = render(<BrandLogo size={size} />);
    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute('width', String(px));
    expect(img).toHaveAttribute('height', String(px));
    expect(img).toHaveAttribute('alt', '');
    expect(img).toHaveAttribute('aria-hidden', 'true');
    expect(img).toHaveAttribute('decoding', 'async');
    expect(img?.getAttribute('src')?.endsWith('/favicon.svg')).toBe(true);
    expect(img?.className).toContain('sd-brand-logo');
    expect(img?.className).toContain(box);
    expect(img).toHaveAttribute('data-size', size);
  });

  it('默认 sm=28，className 可透传但图形/边框不由调用点改', () => {
    const { container } = render(<BrandLogo className="shrink-0" />);
    const img = container.querySelector('img');
    expect(img).toHaveAttribute('width', '28');
    expect(img?.className).toContain('sd-brand-logo');
    expect(img?.className).toContain('shrink-0');
  });
});

describe('BrandWordmark', () => {
  it.each(WORDMARK_SIZES)('%s 档位写进 data-size（字号由 .sd-wordmark CSS 提供）', (size) => {
    const { container } = render(<BrandWordmark size={size} />);
    const wordmark = container.firstElementChild as HTMLElement;
    expect(wordmark.className).toContain('sd-wordmark');
    expect(wordmark).toHaveAttribute('data-size', size);
  });

  it('文本严格为 subdeck：两个 span 之间无空白文本节点', () => {
    const { container } = render(<BrandWordmark />);
    const wordmark = container.firstElementChild as HTMLElement;
    expect(wordmark.textContent).toBe('subdeck');
    expect(wordmark.childNodes).toHaveLength(2);
    for (const node of Array.from(wordmark.childNodes)) {
      expect(node.nodeType).toBe(Node.ELEMENT_NODE);
    }
    const sub = wordmark.children[0] as HTMLElement;
    const deck = wordmark.children[1] as HTMLElement;
    expect(sub.className).toBe('sd-wordmark-sub');
    expect(deck.className).toBe('sd-wordmark-deck');
    expect(sub.textContent).toBe('sub');
    expect(deck.textContent).toBe('deck');
  });

  it('可访问名为整词 subdeck，不加 title', () => {
    // 两段 span 会被 ARIA 名称计算拼成 "sub deck"，故显式标注整词；可见/可选文本仍是 subdeck。
    const { container } = render(<BrandWordmark size="md" />);
    const wordmark = container.firstElementChild as HTMLElement;
    expect(wordmark).toHaveAttribute('aria-label', 'subdeck');
    expect(wordmark.hasAttribute('title')).toBe(false);
    expect(wordmark.className).toContain('sd-wordmark');
  });
});
