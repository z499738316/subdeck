import type { KeyboardEvent } from 'react';

const NAV_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']);

/**
 * 手写按钮式 radiogroup 的键盘行为：方向键循环切换、Home/End 跳首尾，
 * 并把焦点移到新选中的按钮（roving tabindex 由调用方设置）。
 */
export function handleRadioKeyDown<T extends string>(
  event: KeyboardEvent<HTMLElement>,
  options: readonly T[],
  value: T,
  onChange: (next: T) => void,
): void {
  if (!NAV_KEYS.has(event.key) || options.length === 0) return;
  event.preventDefault();
  const index = Math.max(0, options.indexOf(value));
  let nextIndex = index;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
    nextIndex = (index - 1 + options.length) % options.length;
  } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
    nextIndex = (index + 1) % options.length;
  } else if (event.key === 'Home') {
    nextIndex = 0;
  } else if (event.key === 'End') {
    nextIndex = options.length - 1;
  }
  const next = options[nextIndex];
  if (next === undefined) return;
  onChange(next);
  const buttons = Array.from(
    event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [],
  );
  buttons[nextIndex]?.focus();
}
