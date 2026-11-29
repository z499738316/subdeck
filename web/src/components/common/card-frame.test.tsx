import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Pencil, Trash2 } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import {
  CardActions,
  CardDesc,
  CardDescLines,
  CardHead,
  CardIconAction,
  CardIdentity,
  CardMeta,
  CardPath,
  CardSkeleton,
  CardShell,
  CardTitle,
} from './card-frame';

describe('CardShell 统一外框', () => {
  it('渲染 article + testid/aria-label/kind 与 v2 外框类（顶光/阴影由 sd-card 材质承担）', () => {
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
      'rounded-md',
      'border',
      'border-border-soft',
      'hover:border-border-control',
      '@container',
    ]) {
      expect(card.className, expected).toContain(expected);
    }
    // 2.6.0 v2：材质（渐变/阴影/内边距）由 sd-card 承担，不在组件里写死。
    expect(card.className).not.toContain('shadow-panel');
    expect(card.className).not.toContain('rounded-lg');
    expect(card.className).not.toContain('h-[var(--sd-card-h)]');
    expect(card.className).not.toContain('min-h-[180px]');
    expect(card.className).not.toContain('md:min-h-[200px]');
    expect(card.className).not.toContain('p-3');
    expect(card.className).not.toContain('p-4');
    expect(card.className).not.toContain('gap-1.5');
    expect(card.getAttribute('tabindex')).toBeNull();
  });

  it('普通卡也作为容器查询容器（CardFacts 2/3 列自适应）', () => {
    const { container } = render(
      <CardShell label="资源 A 资源" testId="card-demo-2" kind="raw">
        <span>内容</span>
      </CardShell>,
    );
    expect(screen.getByTestId('card-demo-2').className).toContain('@container');
    expect(container.querySelectorAll('article')).toHaveLength(1);
  });
});

describe('CardHead 头部槽位', () => {
  it('左侧徽标槽 + 右侧 40×40 开关槽，头部 44 高', () => {
    render(<CardHead left={<span>类型徽标</span>} right={<button type="button">启停</button>} />);
    const leftSlot = screen.getByText('类型徽标').parentElement as HTMLElement;
    const rightSlot = screen.getByText('启停').parentElement as HTMLElement;
    const head = leftSlot.parentElement as HTMLElement;
    expect(head.getAttribute('data-slot')).toBe('head');
    expect(head.className).toContain('h-[var(--sd-card-head-h)]');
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
  it('描述使用 sd-card-desc 固定两行槽，title 可选', () => {
    render(<CardDesc title="完整描述">两行描述</CardDesc>);
    const desc = screen.getByText('两行描述');
    expect(desc.getAttribute('data-slot')).toBe('desc');
    expect(desc.className).toContain('sd-card-desc');
    expect(desc.getAttribute('title')).toBe('完整描述');
  });

  it('元信息使用 sd-card-meta 单行槽，title 保留全文', () => {
    render(<CardMeta title="统计 · 更新时间">统计 · 更新时间</CardMeta>);
    const meta = screen.getByText('统计 · 更新时间');
    expect(meta.getAttribute('data-slot')).toBe('meta');
    expect(meta.className).toContain('sd-card-meta');
    expect(meta.className).not.toContain('flex-wrap');
    expect(meta.getAttribute('title')).toBe('统计 · 更新时间');
  });

  it('CardDescLines 固定 2 行网格，缺行保留空行', () => {
    const { container } = render(
      <CardDescLines title="第一行\n第二行">
        <span>第一行</span>
      </CardDescLines>,
    );
    const desc = container.firstElementChild as HTMLElement;
    expect(desc.getAttribute('data-slot')).toBe('desc');
    expect(desc.className).toContain('grid-rows-2');
    expect(desc.className).toContain('h-[var(--sd-card-desc-h)]');
    expect(desc.children).toHaveLength(1);
    expect(desc.className).toContain('[&>*]:truncate');
  });
});

describe('CardIdentity 标识行', () => {
  it('图标 + 标题 + 路径固定 44 高，路径 title 可覆盖', () => {
    render(
      <CardIdentity
        icon={<span>图标</span>}
        title="资源 A"
        path="/raw/a.txt"
        pathTitle="完整路径"
      />,
    );
    const identity = screen.getByText('资源 A').closest('[data-slot="identity"]') as HTMLElement;
    expect(identity).not.toBeNull();
    expect(identity.className).toContain('h-[var(--sd-card-identity-h)]');
    expect(screen.getByRole('heading', { level: 2, name: '资源 A' }).className).toContain(
      'leading-6',
    );
    expect(screen.getByText('/raw/a.txt').className).toContain('leading-[18px]');
    expect(screen.getByText('/raw/a.txt').getAttribute('title')).toBe('完整路径');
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
    expect(actions.getAttribute('data-slot')).toBe('actions');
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

describe('CardIconAction 统一图标操作', () => {
  it('icon-only + aria-label/title + size-4；危险操作用 danger-outline', () => {
    render(
      <>
        <CardIconAction label="编辑资源 A" icon={Pencil} testId="icon-edit" />
        <CardIconAction danger label="删除资源 A" icon={Trash2} testId="icon-delete" />
      </>,
    );
    const edit = screen.getByTestId('icon-edit');
    expect(edit.tagName).toBe('BUTTON');
    expect(edit.getAttribute('aria-label')).toBe('编辑资源 A');
    expect(edit.getAttribute('title')).toBe('编辑资源 A');
    expect(edit.textContent).toBe('');
    expect(edit.className).toContain('h-8');
    expect(edit.className).toContain('max-lg:h-[var(--tap-min)]');
    expect(edit.querySelector('svg')?.getAttribute('class')).toContain('size-4');

    const remove = screen.getByTestId('icon-delete');
    expect(remove.className).toContain('text-danger');
    expect(remove.className).toContain('border-danger');
    expect(remove.className).not.toContain('bg-danger-strong');
  });

  it('to 渲染为链接并透传 router state；loading 用旋转图标并标记 aria-busy', () => {
    render(
      <MemoryRouter>
        <CardIconAction
          label="管理模型 A"
          icon={Pencil}
          to="/r/7"
          state={{ from: { pathname: '/', search: '' } }}
          testId="icon-link"
        />
        <CardIconAction label="检查 A" icon={Pencil} loading testId="icon-loading" />
      </MemoryRouter>,
    );
    const link = screen.getByTestId('icon-link');
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe('/r/7');
    expect(link.getAttribute('aria-label')).toBe('管理模型 A');
    expect(link.querySelector('svg')?.getAttribute('class')).toContain('size-4');

    const loading = screen.getByTestId('icon-loading');
    expect(loading).toBeDisabled();
    expect(loading.getAttribute('aria-busy')).toBe('true');
    expect(loading.querySelector('svg')?.getAttribute('class')).toContain('animate-spin');
  });
});

describe('CardSkeleton 骨架', () => {
  it('严格 6 个槽位（头/标识/描述/数据/状态/操作），aria-hidden 且无 tabindex', () => {
    const { container } = render(<CardSkeleton />);
    const skeleton = container.firstElementChild as HTMLElement;
    expect(skeleton.getAttribute('aria-hidden')).toBe('true');
    expect(skeleton.className).toContain('sd-card');
    expect(skeleton.className).toContain('rounded-md');
    expect(skeleton.className).toContain('border-border-soft');
    expect(skeleton.querySelector('[data-slot]')).toBeNull();
    expect(skeleton.children).toHaveLength(6);
    expect(skeleton.children[0].className).toContain('h-[var(--sd-card-head-h)]');
    expect(skeleton.children[1].className).toContain('h-[var(--sd-card-identity-h)]');
    expect(skeleton.children[2].className).toContain('sd-card-desc');
    expect(skeleton.children[3].className).toContain('sd-card-facts');
    expect(skeleton.children[4].className).toContain('sd-card-meta');
    expect(skeleton.children[5].className).toContain('sd-card-actions');
    expect(skeleton.className).not.toContain('min-h-[var(--sd-card-min-h)]');
    expect(skeleton.getAttribute('tabindex')).toBeNull();
  });
});
