import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Boxes, Layers } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { CardFacts } from './card-facts';
import { IconPod } from './icon-pod';
import { iconPodKindFor } from './icon-pod-model';
import { PageHero } from './page-hero';
import { PageTabs } from './page-tabs';
import { StatusChip } from './status-chip';

describe('IconPod', () => {
  it('渲染类型色调与尺寸，装饰性 aria-hidden', () => {
    render(<IconPod kind="rules" size={40} icon={Boxes} />);
    const pod = screen.getByTestId('icon-pod-rules');
    expect(pod.getAttribute('aria-hidden')).toBe('true');
    expect(pod.className).toContain('sd-icon-pod');
    expect(pod.className).toContain('size-10');
    expect(pod.getAttribute('style')).toContain('--color-info');
  });

  it('类型码映射覆盖规则/TVBox/书源/文件/AI/MCP/整包/订阅/通用', () => {
    expect(iconPodKindFor('rules')).toBe('rules');
    expect(iconPodKindFor('tvbox_json')).toBe('tvbox');
    expect(iconPodKindFor('legado_book_source')).toBe('book-source');
    expect(iconPodKindFor('opml')).toBe('file');
    expect(iconPodKindFor('raw')).toBe('file');
    expect(iconPodKindFor('ai_model')).toBe('ai');
    expect(iconPodKindFor('mcp')).toBe('mcp');
    expect(iconPodKindFor('profile')).toBe('profile');
    expect(iconPodKindFor('substore')).toBe('substore');
    expect(iconPodKindFor('unknown')).toBe('generic');
  });
});

describe('StatusChip', () => {
  it('文本必填 + dot + 色调 token', () => {
    render(<StatusChip tone="success">已启用</StatusChip>);
    const chip = screen.getByTestId('status-chip');
    expect(chip.textContent).toBe('已启用');
    expect(chip.querySelector('.sd-chip-dot')).not.toBeNull();
    expect(chip.getAttribute('style')).toContain('--color-success');
  });
});

describe('CardFacts', () => {
  it('最多 3 项，缺值整项省略', () => {
    render(
      <CardFacts
        items={[
          { label: '条目', value: 12 },
          { label: '大小', value: null },
          { label: '格式', value: 'JSON' },
          { label: '来源', value: '本地' },
          { label: '多余', value: '不显示' },
        ]}
      />,
    );
    expect(screen.getByText('条目')).toBeTruthy();
    expect(screen.queryByText('大小')).toBeNull();
    expect(screen.getByText('来源')).toBeTruthy();
    expect(screen.queryByText('多余')).toBeNull();
  });

  it('全部缺值时渲染空轨道（aria-hidden），保证同行卡数据格高度一致', () => {
    const { container } = render(<CardFacts items={[{ label: '条目', value: undefined }]} />);
    const facts = container.firstElementChild as HTMLElement;
    expect(facts.tagName).toBe('DL');
    expect(facts.getAttribute('aria-hidden')).toBe('true');
    expect(facts.getAttribute('data-slot')).toBe('facts');
    expect(facts.children).toHaveLength(0);
  });
});

describe('PageHero', () => {
  it('紧凑操作栏 + sr-only 标题，不渲染 eyebrow/描述/图标', () => {
    render(
      <PageHero
        title="资源"
        meta={<span>v0.0.0-test</span>}
        actions={<button type="button">新建</button>}
      />,
    );
    const hero = screen.getByTestId('page-hero');
    expect(hero.tagName).toBe('SECTION');
    expect(hero.getAttribute('aria-labelledby')).toBe('page-title');
    expect(hero.className).not.toContain('sd-hero');
    const heading = screen.getByRole('heading', { level: 1, name: '资源' });
    expect(heading).toBe(screen.getByTestId('page-hero-title'));
    expect(heading.className).toContain('sr-only');
    expect(screen.getByText('v0.0.0-test')).toBeTruthy();
    expect(screen.getByRole('button', { name: '新建' })).toBeTruthy();
  });

  it('无操作与 meta 时只保留 sr-only 标题，不占高度', () => {
    render(<PageHero title="设置" />);
    const hero = screen.getByTestId('page-hero');
    expect(hero.className).toContain('sr-only');
    expect(screen.getByRole('heading', { level: 1, name: '设置' })).toBeTruthy();
  });
});

describe('PageTabs', () => {
  it('语义为导航，当前项 aria-current=page', () => {
    render(
      <MemoryRouter>
        <PageTabs
          ariaLabel="资源类型"
          activeKey="rules"
          items={[
            { key: 'all', label: '全部', to: '/', count: 9 },
            { key: 'rules', label: '规则', to: '/rules', count: 3, icon: Layers },
          ]}
        />
      </MemoryRouter>,
    );
    const nav = screen.getByTestId('page-tabs');
    expect(nav.tagName).toBe('NAV');
    expect(nav.getAttribute('aria-label')).toBe('资源类型');
    const active = screen.getByRole('link', { name: /规则/ });
    expect(active.getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: /全部/ }).getAttribute('aria-current')).toBeNull();
  });
});
