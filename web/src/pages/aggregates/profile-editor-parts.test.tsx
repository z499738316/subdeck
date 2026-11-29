import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { Aggregate } from '@/lib/api-types';
import { asProfileConfig } from './profile-model';
import { ProfileEditorFooter, ProfileEditorHeader } from './profile-editor-parts';

/*
 * 整包固定保存条（01 AC-F3 · 02-ui §2）：portal 到 document.body，
 * 脱离 `.sd-page-enter` 的 transform 包含块，动画期间与结束后都相对视口定位。
 */
function makeDraft() {
  return {
    name: 'R5-T-整包配置',
    enabled: true,
    config: asProfileConfig({
      subscriptions: [{ name: 'R5-T-订阅', interval: 3600 }],
      rules: [],
      groups: [{ name: 'PROXY', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] }],
      final: 'PROXY',
    }),
  };
}

describe('整包固定保存条 portal', () => {
  it('渲染到 document.body，不在页面子树内，保留固定定位与层级', () => {
    const { container } = render(
      <ProfileEditorFooter
        draft={makeDraft()}
        dirty={false}
        errors={[]}
        saving={false}
        onSave={vi.fn()}
      />,
    );
    const bar = screen.getByTestId('profile-save-bar');

    expect(container.contains(bar), '保存条不在页面子树内').toBe(false);
    expect(bar.parentElement, '保存条直接挂在 body 上').toBe(document.body);
    expect(bar.className).toContain('fixed');
    expect(bar.className).toContain('z-[var(--z-sticky)]');
    expect(bar.className).toContain(
      'bottom-[calc(var(--layout-bottomnav)+var(--layout-footer-mobile-max)+env(safe-area-inset-bottom))]',
    );
    expect(bar.className).toContain(
      'lg:bottom-[calc(var(--layout-footer)+env(safe-area-inset-bottom))]',
    );
    expect(bar.className).toContain('lg:left-[var(--layout-shell-content-left)]');
    expect(bar.className).toContain('lg:right-[var(--layout-shell-content-right)]');
    expect(bar.className).not.toContain('lg:left-[var(--layout-shell)]');
    expect(bar.className, '不提高层级掩盖包含块问题').not.toContain('z-[var(--z-footer)]');
    expect(screen.getByText(/所有修改已保存/)).toBeTruthy();
    expect(screen.getByText(/订阅 1 · 规则集 0 · 策略组 1/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /保存整包配置/ })).toBeDisabled();
  });

  it('有未保存修改时可保存，保存中禁止重复提交', () => {
    const onSave = vi.fn();
    const { rerender } = render(
      <ProfileEditorFooter draft={makeDraft()} dirty errors={[]} saving={false} onSave={onSave} />,
    );
    expect(screen.getByText(/有未保存的修改/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /保存整包配置/ })).toBeEnabled();

    rerender(<ProfileEditorFooter draft={makeDraft()} dirty errors={[]} saving onSave={onSave} />);
    expect(screen.getByRole('button', { name: /保存整包配置/ })).toBeDisabled();
    expect(screen.getByTestId('profile-save-bar').parentElement).toBe(document.body);
  });
});

describe('整包编辑器页头返回', () => {
  it('返回链接的 to 固定为 /aggregates?kind=profile', () => {
    const aggregate = {
      id: 1,
      slug: 'profile-test',
      name: '测试整包',
      kind: 'profile',
      collection: '',
      config: {},
      ruleIds: [],
      rulePolicies: {},
      options: {},
      enabled: true,
      hidden: false,
      revision: 1,
      cachedAt: '',
      createdAt: '',
      updatedAt: '2026-11-30T00:00:00.000Z',
      subscriptions: [],
      publicPath: 'p/test',
      stats: {},
    } as Aggregate;
    render(
      <MemoryRouter>
        <ProfileEditorHeader
          aggregate={aggregate}
          draft={makeDraft()}
          saving={false}
          onHistory={vi.fn()}
          onWizard={vi.fn()}
          onPreview={vi.fn()}
          onSave={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: '返回聚合列表' })).toHaveAttribute(
      'href',
      '/aggregates?kind=profile',
    );
  });
});
