import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SelectorList, type SelectorOption } from './selector-list';

function options(count = 8): SelectorOption[] {
  return Array.from({ length: count }, (_, index) => ({
    id: 101 + index,
    label: `规则${index + 1}`,
  }));
}

describe('SelectorList 关联 ID 展示', () => {
  it('列表项显示名称与内部 #id，搜索框提示名称或 ID', () => {
    render(<SelectorList options={options()} selected={[]} onChange={vi.fn()} testId="rules" />);
    const list = screen.getByTestId('rules');
    expect(list.textContent).toContain('规则1');
    expect(list.textContent).toContain('#101');
    expect(screen.getByPlaceholderText('搜索名称或 ID')).not.toBeNull();
  });

  it('已选 chip 显示名称与 #id，移除时不改变其他选择', () => {
    const onChange = vi.fn();
    render(
      <SelectorList options={options()} selected={[101, 103]} onChange={onChange} testId="rules" />,
    );
    const chips = screen.getByTestId('rules-selected');
    expect(chips.textContent).toContain('规则1');
    expect(chips.textContent).toContain('#101');
    expect(chips.textContent).toContain('规则3');
    expect(chips.textContent).toContain('#103');
    fireEvent.click(screen.getByRole('button', { name: '移除 规则1' }));
    expect(onChange).toHaveBeenCalledWith([103]);
  });
});

describe('SelectorList 搜索、空状态与响应式', () => {
  it('关闭 showId 时只显示名称（Sub-Store 按名称关联）', () => {
    render(
      <SelectorList
        options={[{ id: '订阅甲', label: '订阅甲', meta: 'https://sub.example' }]}
        selected={['订阅甲']}
        onChange={vi.fn()}
        showId={false}
        testId="subs"
      />,
    );
    const chips = screen.getByTestId('subs-selected');
    expect(chips.textContent).toContain('订阅甲');
    expect(chips.textContent).not.toContain('#');
  });

  it('可按 #id 搜索，并区分空状态与无匹配', async () => {
    render(<SelectorList options={options()} selected={[]} onChange={vi.fn()} testId="rules" />);
    const search = screen.getByPlaceholderText('搜索名称或 ID');
    fireEvent.change(search, { target: { value: '#103' } });
    await waitFor(() => expect(screen.queryByText('规则1')).toBeNull());
    expect(screen.getByText('规则3')).not.toBeNull();
    expect(screen.queryByText('没有匹配的资源')).toBeNull();

    fireEvent.change(search, { target: { value: '不存在' } });
    await waitFor(() => expect(screen.getByText('没有匹配的资源')).not.toBeNull());
  });

  it('没有可选项时显示暂无可关联资源', () => {
    render(<SelectorList options={[]} selected={[]} onChange={vi.fn()} testId="rules" />);
    expect(screen.getByText('暂无可关联资源')).not.toBeNull();
  });

  it('390px 可换行：已选 chip 使用 flex-wrap 且不截断容器', () => {
    render(<SelectorList options={options()} selected={[101]} onChange={vi.fn()} testId="rules" />);
    const chips = screen.getByTestId('rules-selected');
    expect(chips.className).toContain('flex-wrap');
    expect(chips.className).toContain('min-w-0');
    const rowLabel = screen.getByTestId('rules').querySelector('label .flex-wrap');
    expect(rowLabel?.className).toContain('flex-wrap');
  });
});
