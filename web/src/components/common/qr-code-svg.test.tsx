import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { encodeQr } from '@/lib/qr';
import { QrCodeSvg, QR_QUIET_ZONE } from './qr-code-svg';

const SAMPLE = 'https://deck.example.test/sub/demo?target=mihomo';

function renderSample(className?: string) {
  const matrix = encodeQr(SAMPLE);
  render(
    <QrCodeSvg
      matrix={matrix}
      label="订阅链接二维码：Clash / mihomo"
      testId="link-qr-code"
      className={className}
    />,
  );
  return matrix;
}

describe('QrCodeSvg：结构、静区与固定黑白', () => {
  it('role=img + aria-label，viewBox 含 4 模块静区且单 path 绘制全部深色模块', () => {
    const matrix = renderSample('w-[min(240px,100%)] aspect-square h-auto');
    const svg = screen.getByRole('img', { name: '订阅链接二维码：Clash / mihomo' });
    expect(svg).toHaveAttribute('data-testid', 'link-qr-code');
    expect(svg).toHaveAttribute('viewBox', `0 0 ${matrix.size + 8} ${matrix.size + 8}`);
    expect(svg).toHaveAttribute('shape-rendering', 'crispEdges');
    expect(svg.getAttribute('class') || '').toContain('w-[min(240px,100%)]');
    const rect = svg.querySelector('rect');
    expect(rect).not.toBeNull();
    expect(rect?.getAttribute('fill')).toBe('white');
    expect(rect?.getAttribute('width')).toBe(String(matrix.size + 8));
    expect(rect?.getAttribute('height')).toBe(String(matrix.size + 8));
    const paths = svg.querySelectorAll('path');
    expect(paths).toHaveLength(1);
    const path = paths[0];
    expect(path.getAttribute('fill')).toBe('black');
    const d = path.getAttribute('d') || '';
    let darkCount = 0;
    for (const row of matrix.rows) {
      for (const cell of row) darkCount += cell;
    }
    expect(d.match(/M\d+ \d+h1v1h-1z/g)?.length).toBe(darkCount);
    for (const match of d.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
      const x = Number(match[1]);
      const y = Number(match[2]);
      expect(x).toBeGreaterThanOrEqual(QR_QUIET_ZONE);
      expect(y).toBeGreaterThanOrEqual(QR_QUIET_ZONE);
      expect(x).toBeLessThan(QR_QUIET_ZONE + matrix.size);
      expect(y).toBeLessThan(QR_QUIET_ZONE + matrix.size);
    }
    // 左上定位图案第一个模块为深色，坐标从静区 4 开始。
    expect(d.startsWith(`M${QR_QUIET_ZONE} ${QR_QUIET_ZONE}h1v1h-1z`)).toBe(true);
  });

  it('不渲染 title/desc/敏感属性/外部资源；深色主题下仍为白底黑码', () => {
    document.documentElement.dataset.theme = 'dark';
    renderSample('w-[min(240px,100%)]');
    const svg = screen.getByRole('img');
    expect(svg.querySelector('title, desc, image')).toBeNull();
    expect(svg.querySelector('[href], [xlink\\:href]')).toBeNull();
    const outer = svg.outerHTML;
    expect(outer).not.toContain('deck.example.test');
    expect(outer).not.toContain('target=mihomo');
    const attrs = Array.from(svg.attributes).map((attr) => `${attr.name}=${attr.value}`);
    expect(attrs.some((value) => value.includes('https://'))).toBe(false);
    expect(outer).not.toContain('dark:');
    expect(svg.querySelector('rect')?.getAttribute('fill')).toBe('white');
    expect(svg.querySelector('path')?.getAttribute('fill')).toBe('black');
    delete document.documentElement.dataset.theme;
  });
});
