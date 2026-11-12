import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  CardActions,
  CardDesc,
  CardHead,
  CardMeta,
  CardPath,
  CardSkeleton,
  CardShell,
  CardTitle,
} from './card-frame';

describe('CardShell 统一外框', () => {
  it('渲染 article + testid/aria-label/kind 与共用外框类，不再带旧高度/内边距类', () => {
    render(
      <CardShell label="资源 A 资源" testId="card-demo-1" kind="raw">
        <span>卡片内容</span>
      </CardShell>,
    );
    const card = screen.getByTestId('card-demo-1');
    expect(card.tagName).toBe('ARTICLE');
    expect(card.getAttribute('aria-label')).toBe('资源 A 资源');
    expect(card.getAttribute('data-kind')).toBe('raw');
    expect(card.textContent).toBe('卡片内容');
    for (const expected of [
      'sd-card',
      'sd-card-paper',
      'rounded-lg',
      'border',
      'border-border-soft',
      'bg-surface',
      'shadow-panel',
    ]) {
      expect(card.className, expected).toContain(expected);
    }
    expect(card.className).not.toContain('min-h-[180px]');
    expect(card.className).not.toContain('md:min-h-[200px]');
    expect(card.className).not.toContain('p-3');
    expect(card.className).not.toContain('p-4');
    expect(card.className).not.toContain('gap-1.5');
    expect(card.getAttribute('tabindex')).toBeNull();
  });

  it('只有 container 时追加 @container，普通卡不追加', () => {
    const { container, rerender } = render(
      <CardShell label="资源 A 资源" testId="card-demo-2" kind="raw">
        <span>内容</span>
      </CardShell>,
    );
    expect(screen.getByTestId('card-demo-2').className).not.toContain('@container');
    rerender(
      <CardShell label="资源 A 资源" testId="card-demo-2" kind="raw" container>
        <span>内容</span>
      </CardShell>,
    );
    expect(screen.getByTestId('card-demo-2').className).toContain('@container');
    expect(container.querySelectorAll('article')).toHaveLength(1);
  });
});

describe('CardHead 头部槽位', () => {
  it('左侧徽标槽 + 右侧 40×40 开关槽，头部 40 高', () => {
    render(<CardHead left={<span>类型徽标</span>} right={<button type="button">启停</button>} />);
    const leftSlot = screen.getByText('类型徽标').parentElement as HTMLElement;
    const rightSlot = screen.getByText('启停').parentElement as HTMLElement;
    const head = leftSlot.parentElement as HTMLElement;
    expect(head.className).toContain('h-10');
    expect(head.className).toContain('shrink-0');
    expect(head.className).toContain('justify-between');
    expect(leftSlot.className).toContain('flex-1');
    expect(leftSlot.className).toContain('min-w-0');
    expect(leftSlot.className).toContain('overflow-hidden');
    expect(rightSlot.className).toContain('size-10');
    expect(rightSlot.className).toContain('shrink-0');
    expect(rightSlot.className).toContain('justify-center');
    expect(head.firstElementChild).toBe(leftSlot);
    expect(head.lastElementChild).toBe(rightSlot);
  });

  it('没有右侧内容时不渲染右侧槽位', () => {
    const { container } = render(<CardHead left={<span>仅徽标</span>} />);
    const head = container.firstElementChild as HTMLElement;
    expect(head.children).toHaveLength(1);
    expect(head.firstElementChild?.textContent).toBe('仅徽标');
  });
});

describe('CardTitle / CardPath 单行截断', () => {
  it('标题为 h2 单行截断，title 保留全文且不再是链接', () => {
    render(<CardTitle title="很长的资源名称">很长的资源名称</CardTitle>);
    const title = screen.getByRole('heading', { level: 2, name: '很长的资源名称' });
    expect(title.tagName).toBe('H2');
    expect(title.className).toContain('truncate');
    expect(title.getAttribute('title')).toBe('很长的资源名称');
    expect(title.querySelector('a')).toBeNull();
  });

  it('路径为 p 等宽单行截断，title 保留全文', () => {
    render(<CardPath title="/raw/demo.txt">/raw/demo.txt</CardPath>);
    const path = screen.getByTitle('/raw/demo.txt');
    expect(path.tagName).toBe('P');
    expect(path.className).toContain('truncate');
    expect(path.className).toContain('font-mono');
    expect(path.className).not.toContain('break-all');
    expect(path.textContent).toBe('/raw/demo.txt');
  });
});

describe('CardDesc / CardMeta 内容槽位', () => {
  it('描述使用 sd-card-desc 固定槽，title 可选', () => {
    render(<CardDesc title="完整描述">两行描述</CardDesc>);
    const desc = screen.getByText('两行描述');
    expect(desc.className).toContain('sd-card-desc');
    expect(desc.getAttribute('title')).toBe('完整描述');
  });

  it('元信息使用 sd-card-meta 单行槽，title 保留全文', () => {
    render(<CardMeta title="统计 · 更新时间">统计 · 更新时间</CardMeta>);
    const meta = screen.getByText('统计 · 更新时间');
    expect(meta.className).toContain('sd-card-meta');
    expect(meta.className).not.toContain('flex-wrap');
    expect(meta.getAttribute('title')).toBe('统计 · 更新时间');
  });
});

describe('CardActions 操作区', () => {
  it('左右两个槽位，testid 落在操作区容器上', () => {
    render(
      <CardActions
        testId="card-actions-1"
        left={<button type="button">复制</button>}
        right={<button type="button">删除</button>}
      />,
    );
    const actions = screen.getByTestId('card-actions-1');
    const left = actions.querySelector('.sd-card-actions-left') as HTMLElement;
    const right = actions.querySelector('.sd-card-actions-right') as HTMLElement;
    expect(actions.className).toContain('sd-card-actions');
    expect(left).not.toBeNull();
    expect(right).not.toBeNull();
    expect(left.textContent).toBe('复制');
    expect(right.textContent).toBe('删除');
    expect(actions.firstElementChild).toBe(left);
    expect(actions.lastElementChild).toBe(right);
  });

  it('未传 testid 时不输出 data-testid', () => {
    const { container } = render(<CardActions left={<span>左</span>} right={<span>右</span>} />);
    const actions = container.firstElementChild as HTMLElement;
    expect(actions.getAttribute('data-testid')).toBeNull();
    expect(actions.querySelectorAll('.sd-card-actions-left')).toHaveLength(1);
    expect(actions.querySelectorAll('.sd-card-actions-right')).toHaveLength(1);
  });
});

describe('CardSkeleton 骨架', () => {
  it('与真实卡同高、aria-hidden 且无 tabindex', () => {
    const { container } = render(<CardSkeleton />);
    const skeleton = container.firstElementChild as HTMLElement;
    expect(skeleton.getAttribute('aria-hidden')).toBe('true');
    expect(skeleton.className).toContain('h-[var(--sd-card-h)]');
    expect(skeleton.className).toContain('rounded-lg');
    expect(skeleton.className).toContain('border-border-soft');
    expect(skeleton.className).not.toContain('min-h-[180px]');
    expect(skeleton.className).not.toContain('md:min-h-[200px]');
    expect(skeleton.getAttribute('tabindex')).toBeNull();
  });
});
