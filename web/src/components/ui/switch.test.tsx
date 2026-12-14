import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Switch } from './switch';

describe('Switch', () => {
  it('default: root is the hit area (<900 → --tap-min with offsetting margins), track is 40×22', () => {
    const onCheckedChange = vi.fn();
    render(<Switch aria-label="默认开关" onCheckedChange={onCheckedChange} />);
    const root = screen.getByRole('switch', { name: '默认开关' });
    // 命中区只在 <900 抬到 40×40，等量负 margin 抵消；≥900 根节点贴合轨道。
    expect(root.className).toContain('max-lg:size-[var(--tap-min)]');
    expect(root.className).toContain('max-lg:-my-[calc((var(--tap-min)-22px)/2)]');
    expect(root.className).not.toMatch(/(^|\s)(h-\[20px\]|w-\[36px\]|h-\[22px\]|w-\[40px\]|size-)/);
    expect(root.className).toContain('peer');
    // ≥900 根节点即轨道外形（rounded-full + 全局焦点环，同修复前）；<900 改直角，焦点环挪到轨道。
    expect(root.className).toContain('rounded-full');
    expect(root.className).toContain('max-lg:rounded-none');
    expect(root.className).toContain('max-lg:focus-visible:outline-none!');

    const track = root.firstElementChild as HTMLElement;
    expect(track).toHaveAttribute('data-slot', 'switch-track');
    expect(track.className).toContain('h-[22px]');
    expect(track.className).toContain('w-[40px]');
    expect(track.className).toContain('max-lg:group-focus-visible/switch:outline-2');
    expect(track.className).toContain('group-data-[state=checked]/switch:bg-accent-fill');
    const thumb = track.firstElementChild as HTMLElement;
    expect(thumb).toHaveAttribute('data-state', 'unchecked');
    expect(thumb.className).toContain('size-4');
    expect(thumb.className).toContain('translate-x-[2px]');
    expect(thumb.className).toContain('data-[state=checked]:translate-x-[20px]');

    fireEvent.click(root);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
    expect(root).toHaveAttribute('aria-checked', 'true');
  });

  it('default: disabled switch does not toggle', () => {
    const onCheckedChange = vi.fn();
    render(<Switch aria-label="禁用开关" disabled onCheckedChange={onCheckedChange} />);
    fireEvent.click(screen.getByRole('switch', { name: '禁用开关' }));
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  it('card hit area is 40×40 while the visual track stays 40×22', () => {
    const onCheckedChange = vi.fn();
    render(<Switch hitArea="card" aria-label="卡片开关" onCheckedChange={onCheckedChange} />);
    const root = screen.getByRole('switch', { name: '卡片开关' });
    expect(root.className).toContain('size-[var(--tap-min)]');
    expect(root.className).not.toContain('h-[22px]');

    const track = root.firstElementChild as HTMLElement;
    expect(track).not.toBeNull();
    expect(track.className).toContain('h-[22px]');
    expect(track.className).toContain('w-[40px]');
    expect(track.querySelector('[data-state]')).not.toBeNull();

    fireEvent.click(root);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });
});
