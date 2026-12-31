import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SearchInput } from './search-input';

function searchBox() {
  return screen.getByRole('searchbox');
}

function change(value: string) {
  fireEvent.change(searchBox(), { target: { value } });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('SearchInput 外部 value 同步', () => {
  it('外部清空同步 draft，且 onChange 身份变化不回写旧值', () => {
    vi.useFakeTimers();
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<SearchInput value="staging" onChange={first} debounceMs={250} />);
    expect(searchBox()).toHaveValue('staging');
    rerender(<SearchInput value="" onChange={second} debounceMs={250} />);
    expect(searchBox()).toHaveValue('');
    act(() => vi.runAllTimers());
    rerender(<SearchInput value="" onChange={first} debounceMs={250} />);
    act(() => vi.runAllTimers());
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
  });

  it('外部清空取消 pending debounce，旧输入不回写', () => {
    vi.useFakeTimers();
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<SearchInput value="staging" onChange={first} debounceMs={250} />);
    change('staging-next');
    act(() => vi.advanceTimersByTime(100));
    rerender(<SearchInput value="" onChange={second} debounceMs={250} />);
    expect(searchBox()).toHaveValue('');
    act(() => vi.advanceTimersByTime(1000));
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
  });

  it('外部受控更新同步 draft 并取消 pending', () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    const { rerender } = render(<SearchInput value="old" onChange={onChange} debounceMs={250} />);
    change('typed');
    rerender(<SearchInput value="external" onChange={onChange} debounceMs={250} />);
    expect(searchBox()).toHaveValue('external');
    act(() => vi.advanceTimersByTime(500));
    expect(onChange).not.toHaveBeenCalled();
    change('next');
    act(() => vi.advanceTimersByTime(250));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('next');
  });
});

describe('SearchInput 输入 debounce', () => {
  it('用户输入按 debounceMs 推送最新值', () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    render(<SearchInput value="" onChange={onChange} debounceMs={250} />);
    change('st');
    expect(searchBox()).toHaveValue('st');
    expect(onChange).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(100));
    change('sta');
    act(() => vi.advanceTimersByTime(249));
    expect(onChange).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('sta');
  });

  it('多次快速输入只推送最后的值', () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    render(<SearchInput value="" onChange={onChange} debounceMs={250} />);
    for (const value of ['a', 'ab', 'abc']) {
      change(value);
      act(() => vi.advanceTimersByTime(100));
    }
    act(() => vi.advanceTimersByTime(250));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('abc');
  });

  it('输入回到已推送值时取消 pending 不重复推送', () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    render(<SearchInput value="abc" onChange={onChange} debounceMs={250} />);
    change('abcd');
    change('abc');
    act(() => vi.advanceTimersByTime(500));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('SearchInput 清除与卸载', () => {
  it('清除按钮立即推送空值、调用 onClear 并取消 pending', () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    const onClear = vi.fn();
    render(<SearchInput value="staging" onChange={onChange} onClear={onClear} debounceMs={250} />);
    change('staging-x');
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(searchBox()).toHaveValue('');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('');
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: '清除搜索' })).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(500));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('旧值已推送后清除：同值回传不重复推送', () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    const { rerender } = render(<SearchInput value="" onChange={onChange} debounceMs={250} />);
    change('abc');
    act(() => vi.advanceTimersByTime(250));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('abc');
    rerender(<SearchInput value="abc" onChange={onChange} debounceMs={250} />);
    act(() => vi.runAllTimers());
    expect(onChange).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(onChange).toHaveBeenLastCalledWith('');
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});

describe('SearchInput 清除后的焦点与卸载', () => {
  it('卸载时清理 pending timer', () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    const { unmount } = render(<SearchInput value="" onChange={onChange} debounceMs={250} />);
    change('bye');
    unmount();
    act(() => vi.advanceTimersByTime(1000));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('点击清除按钮后焦点回到输入框（清除按钮卸载也不丢焦点）', () => {
    vi.useFakeTimers();
    render(<SearchInput value="staging" onChange={vi.fn()} debounceMs={250} />);
    const box = searchBox();
    box.focus();
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(screen.queryByRole('button', { name: '清除搜索' })).not.toBeInTheDocument();
    expect(box).toHaveFocus();
  });

  it('外部 value 清空后焦点回到输入框', () => {
    const { rerender } = render(
      <SearchInput value="staging" onChange={vi.fn()} debounceMs={250} />,
    );
    const box = searchBox();
    rerender(<SearchInput value="" onChange={vi.fn()} debounceMs={250} />);
    expect(box).toHaveValue('');
    expect(box).toHaveFocus();
  });
});
