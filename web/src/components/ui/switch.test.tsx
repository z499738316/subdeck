import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Switch } from './switch';

describe('Switch', () => {
  it('keeps the default 36×20 track as the root element', () => {
    render(<Switch aria-label="默认开关" />);
    const root = screen.getByRole('switch', { name: '默认开关' });
    expect(root.className).toContain('h-[20px]');
    expect(root.className).toContain('w-[36px]');
    const thumb = root.firstElementChild as HTMLElement;
    expect(thumb).toHaveAttribute('data-state');
    expect(thumb.className).toContain('size-3.5');
  });

  it('card hit area is 40×40 while the visual track stays 36×20', () => {
    const onCheckedChange = vi.fn();
    render(<Switch hitArea="card" aria-label="卡片开关" onCheckedChange={onCheckedChange} />);
    const root = screen.getByRole('switch', { name: '卡片开关' });
    expect(root.className).toContain('size-[var(--tap-min)]');
    expect(root.className).not.toContain('h-[20px]');

    const track = root.firstElementChild as HTMLElement;
    expect(track).not.toBeNull();
    expect(track.className).toContain('h-[20px]');
    expect(track.className).toContain('w-[36px]');
    expect(track.querySelector('[data-state]')).not.toBeNull();

    fireEvent.click(root);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });
});
