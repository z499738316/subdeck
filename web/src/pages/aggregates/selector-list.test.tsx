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

function reorderCheckbox(testId: string, id: number): HTMLInputElement {
  return document.getElementById(`selector-${testId}-${id}`) as HTMLInputElement;
}

describe('SelectorList reorderable 默认行为', () => {
  it('已选 chip 仍是列表外，全选重置为全部可用', () => {
    const onChange = vi.fn();
    const withDisabled = [
      { id: 201, label: '甲' },
      { id: 202, label: '乙' },
      { id: 203, label: '丙', disabledReason: '资源已停用' },
    ];
    render(
      <SelectorList options={withDisabled} selected={[203]} onChange={onChange} testId="rules" />,
    );
    expect(screen.getByTestId('rules-selected').tagName).toBe('DIV');
    expect(screen.queryByRole('list', { name: '已选资源顺序' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '全选可用' }));
    expect(onChange).toHaveBeenCalledWith([201, 202]);
  });
});

describe('SelectorList reorderable 有序操作', () => {
  it('上下移动、移除、边界禁用与播报', () => {
    const onChange = vi.fn();
    render(
      <SelectorList
        options={options()}
        selected={[101, 103]}
        onChange={onChange}
        testId="rules"
        reorderable
      />,
    );
    const list = screen.getByRole('list', { name: '已选资源顺序' });
    expect(list.tagName).toBe('OL');
    expect(list.textContent).toContain('规则1');
    expect(list.textContent).toContain('#101');
    expect(list.textContent).toContain('规则3');

    const up = screen.getByRole('button', { name: '上移「规则1」' });
    expect(up).toBeDisabled();
    expect(up.getAttribute('title')).toBe('已经是第一位');
    const down = screen.getByRole('button', { name: '下移「规则3」' });
    expect(down).toBeDisabled();
    expect(down.getAttribute('title')).toBe('已经是最后一位');

    fireEvent.click(screen.getByRole('button', { name: '下移「规则1」' }));
    expect(onChange).toHaveBeenCalledWith([103, 101]);
    expect(screen.getByText('规则1 已移到第 2 位')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '移除「规则3」' }));
    expect(onChange).toHaveBeenCalledWith([101]);
  });
});

describe('SelectorList reorderable 追加与移除', () => {
  it('单资源显示列表，勾选追加末尾、取消移除、全选只追加', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <SelectorList
        options={options()}
        selected={[101]}
        onChange={onChange}
        testId="rules"
        reorderable
      />,
    );
    expect(screen.getByRole('list', { name: '已选资源顺序' }).textContent).toContain('规则1');
    fireEvent.click(reorderCheckbox('rules', 105));
    expect(onChange).toHaveBeenCalledWith([101, 105]);

    fireEvent.click(screen.getByRole('button', { name: '全选可用' }));
    expect(onChange).toHaveBeenCalledWith([101, 102, 103, 104, 105, 106, 107, 108]);

    rerender(
      <SelectorList
        options={options()}
        selected={[101, 105]}
        onChange={onChange}
        testId="rules"
        reorderable
      />,
    );
    fireEvent.click(reorderCheckbox('rules', 101));
    expect(onChange).toHaveBeenCalledWith([105]);
  });
});

describe('SelectorList reorderable 异常行', () => {
  it('只在有序列表出现，不进入候选勾选区', () => {
    const onChange = vi.fn();
    const optionsWithHidden = [
      ...options(),
      {
        id: 999,
        label: '已删除资源',
        selectedStatus: '已移除',
        selectedTone: 'danger' as const,
        hideInList: true,
      },
    ];
    render(
      <SelectorList
        options={optionsWithHidden}
        selected={[101, 999]}
        onChange={onChange}
        testId="rules"
        reorderable
      />,
    );
    const list = screen.getByRole('list', { name: '已选资源顺序' });
    expect(list.textContent).toContain('已删除资源');
    expect(list.textContent).toContain('已移除');
    expect(document.getElementById('selector-rules-999')).toBeNull();
    expect(screen.getByTestId('rules').textContent).toContain('已选 2 / 8');
  });
});
