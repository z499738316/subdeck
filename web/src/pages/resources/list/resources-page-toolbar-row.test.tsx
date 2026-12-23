import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { ResourcesToolbarRow } from './resources-page-toolbar-row';

function renderRow(
  overrides: Partial<ComponentProps<typeof ResourcesToolbarRow>> = {},
): ReturnType<typeof renderWithProviders> {
  return renderWithProviders(
    <ResourcesToolbarRow
      filter="rules"
      query=""
      onQueryChange={vi.fn()}
      view="grid"
      onViewChange={vi.fn()}
      resultCount={3}
      loading={false}
      onRefresh={vi.fn()}
      refreshing={false}
      onCreate={vi.fn()}
      createLabel="新建规则"
      {...overrides}
    />,
  );
}

describe('ResourcesToolbarRow', () => {
  it('keeps refresh, view toggle and create in the right-side action group', async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn();
    const onCreate = vi.fn();
    renderRow({ onRefresh, onCreate });

    expect(screen.getByText('共 3 个结果')).toBeInTheDocument();
    expect(screen.queryByTestId('resources-truncated-note')).toBeNull();
    expect(screen.queryByText(/仅显示前 200/)).toBeNull();
    const refresh = screen.getByTestId('action-refresh-toolbar');
    const create = screen.getByTestId('action-new-resource');
    const grid = screen.getByTestId('view-grid');
    const table = screen.getByTestId('view-table');
    // 2026-11-28：新建/视图切换只放图标，文字进 aria-label/title。
    expect(create.textContent).toBe('');
    expect(create).toHaveAttribute('aria-label', '新建规则');
    expect(create).toHaveAttribute('title', '新建规则');
    expect(grid.textContent).toBe('');
    expect(grid).toHaveAttribute('aria-label', '卡片视图');
    expect(grid).toHaveAttribute('title', '卡片视图');
    expect(table.textContent).toBe('');
    expect(table).toHaveAttribute('aria-label', '表格视图');
    expect(table).toHaveAttribute('title', '表格视图');
    expect(grid).toHaveAttribute('aria-pressed', 'true');
    expect(table).toHaveAttribute('aria-pressed', 'false');
    expect(refresh.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(table.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.click(refresh);
    await user.click(create);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('keeps the refresh loading state and result-count loading placeholder', () => {
    renderRow({ refreshing: true, loading: true });
    const refresh = screen.getByTestId('action-refresh-toolbar');
    expect(refresh).toHaveAttribute('aria-busy', 'true');
    expect(refresh).toBeDisabled();
    expect(screen.getByText('加载中…')).toBeInTheDocument();
  });

  it('formats large totals and shows a dash when the count is unavailable', () => {
    const { unmount } = renderRow({ resultCount: 1234 });
    expect(screen.getByText('共 1,234 个结果')).toBeInTheDocument();
    unmount();
    renderRow({ resultCount: null });
    expect(screen.getByTestId('resources-result-count').textContent).toBe('—');
  });
});

describe('ResourcesToolbarRow · 缩窄态文案（批 2 裁决二）', () => {
  it('switches to「匹配 N 个结果」only in the narrowed state (裁决二)', () => {
    const first = renderRow({ narrowed: true, resultCount: 1234 });
    expect(screen.getByText('匹配 1,234 个结果')).toBeInTheDocument();
    expect(screen.queryByText('共 1,234 个结果')).toBeNull();
    first.unmount();
    // 非缩窄态（缺省）保持原文案。
    const second = renderRow({ resultCount: 12 });
    expect(screen.getByText('共 12 个结果')).toBeInTheDocument();
    second.unmount();
    // 加载中/不可用分支不因缩窄态改变。
    const third = renderRow({ narrowed: true, loading: true });
    expect(screen.getByText('加载中…')).toBeInTheDocument();
    third.unmount();
    const fourth = renderRow({ narrowed: true, resultCount: null });
    expect(screen.getByTestId('resources-result-count').textContent).toBe('—');
    fourth.unmount();
  });
});
