import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ChartDataTable } from './chart-data-table';

/*
 * S2c 触控目标：<900 可点击元素自身 ≥ --tap-min（ui:check 按元素盒子判定），
 * 增大的部分用等量负 margin 抵消；焦点环画在内层视觉本体上，不随命中区变大。
 * 真实尺寸与像素对比由 ui:check / e2e 在浏览器里验证，这里只锁定类名契约。
 */

function readWeb(relative: string): string {
  const candidates = [
    path.resolve(process.cwd(), 'web', relative),
    path.resolve(process.cwd(), relative),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error(`找不到前端文件：${relative}`);
  return readFileSync(found, 'utf8');
}

const INNER_RING = 'max-lg:group-focus-visible/hit:outline-2';

describe('图表“数据表”按钮', () => {
  it('<900 按钮抬到 --tap-min 并用负 margin 抵消，视觉与焦点环在 32px 内层', () => {
    render(
      <ChartDataTable
        data={[{ label: 'a', v: 1 }]}
        series={[{ key: 'v', label: 'V' }]}
        xKey="label"
      />,
    );
    const button = screen.getByTestId('chart-data-table');
    expect(button.className).toContain('max-lg:min-h-[var(--tap-min)]');
    expect(button.className).toContain('max-lg:-my-[calc((var(--tap-min)-32px)/2)]');
    expect(button.className).toContain('max-lg:focus-visible:outline-none!');
    expect(button.className).not.toContain('min-h-8');
    const inner = button.firstElementChild as HTMLElement;
    expect(inner.className).toContain('min-h-8');
    expect(inner.className).toContain(INNER_RING);
    expect(inner).toHaveTextContent('数据表');

    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('table')).toBeInTheDocument();
  });
});

describe('调用点命中区（源码契约）', () => {
  it('移动顶栏品牌链接：<900 链接本身 ≥ --tap-min，焦点环在内层品牌标', () => {
    const source = readWeb('src/app/shell-topbars.tsx');
    expect(source).toContain('max-lg:min-h-[var(--tap-min)]');
    expect(source).toContain(INNER_RING);
  });

  it('聚合页文字按钮：按一行行高等量负 margin 抵消', () => {
    const source = readWeb('src/pages/aggregates/aggregates-page.tsx');
    expect(source).toContain(
      'max-lg:-my-[calc((var(--tap-min)-1lh)/2)] max-lg:min-h-[var(--tap-min)]',
    );
    expect(source).toContain(INNER_RING);
  });

  it('MCP 服务卡删除按钮：<900 宽抬到 --tap-min，悬停底色与焦点环在内层 36px 视觉块', () => {
    const source = readWeb('src/pages/mcp/servers/server-cards.tsx');
    expect(source).toContain(
      'max-lg:-mx-[calc((var(--tap-min)-36px)/2)] max-lg:w-[var(--tap-min)]',
    );
    expect(source).toContain('max-lg:hover:bg-transparent!');
    expect(source).toContain('max-lg:w-[36px]');
    expect(source).toContain('max-lg:group-hover/hit:bg-surface-hover');
    expect(source).toContain('max-lg:group-focus-visible/hit:outline-2');
  });
});
