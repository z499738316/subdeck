import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { LoadingState } from '@/components/common/loading-state';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from './alert-dialog';
import { Button } from './button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from './dropdown-menu';
import { Tabs, TabsList, TabsTrigger } from './tabs';

// 只断言类名接线，不断言具体时长：时长由 globals.css 的 keyframes 与 tokens 决定。
const LEGACY_ANIMATION_CLASSES = [
  'animate-in',
  'animate-out',
  'fade-in-0',
  'fade-out-0',
  'zoom-in-95',
  'zoom-out-95',
];

describe('动效类名接线（02-ui §6.2 / §6.3 / §6.9）', () => {
  it('Button 根节点带 sd-pressable', () => {
    render(<Button>保存</Button>);
    expect(screen.getByRole('button', { name: '保存' })).toHaveClass('sd-pressable');
  });

  it('TabsTrigger 带 sd-pressable', () => {
    render(
      <Tabs defaultValue="rules">
        <TabsList>
          <TabsTrigger value="rules">规则</TabsTrigger>
          <TabsTrigger value="tvbox">TVBox</TabsTrigger>
        </TabsList>
      </Tabs>,
    );
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(2);
    for (const tab of tabs) expect(tab).toHaveClass('sd-pressable');
  });

  it('LoadingState 骨架块使用 sd-skeleton 且不再使用 animate-pulse', () => {
    const { container } = render(<LoadingState variant="card" rows={1} />);
    expect(container.querySelectorAll('.sd-skeleton').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('.animate-pulse')).toHaveLength(0);
  });
});

describe('浮层动效类名接线（02-ui §6.3 / §6.9）', () => {
  it('Dialog 打开时 overlay / content 使用自有动效类并保留定位工具类', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>编辑资源</DialogTitle>
          <DialogDescription>动效类名检查</DialogDescription>
        </DialogContent>
      </Dialog>,
    );
    const overlay = document.querySelector('.sd-dialog-overlay');
    expect(overlay).not.toBeNull();
    expect(overlay).toHaveAttribute('data-state', 'open');

    const content = screen.getByRole('dialog');
    expect(content).toHaveClass('sd-dialog-content');
    expect(content).toHaveClass('-translate-x-1/2', '-translate-y-1/2');
    for (const legacy of LEGACY_ANIMATION_CLASSES) {
      expect(content).not.toHaveClass(legacy);
      expect(overlay).not.toHaveClass(legacy);
    }
  });

  it('AlertDialog 打开时 overlay / content 使用自有动效类', () => {
    render(
      <AlertDialog open>
        <AlertDialogContent>
          <AlertDialogTitle>删除资源？</AlertDialogTitle>
          <AlertDialogDescription>该操作不可撤销。</AlertDialogDescription>
        </AlertDialogContent>
      </AlertDialog>,
    );
    expect(document.querySelector('.sd-dialog-overlay')).toHaveAttribute('data-state', 'open');
    expect(screen.getByRole('alertdialog')).toHaveClass('sd-dialog-content');
  });

  it('DropdownMenuItem 带 sd-pressable 且保留 highlight 样式', () => {
    render(
      <DropdownMenu open>
        <DropdownMenuContent>
          <DropdownMenuItem>编辑</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    const item = screen.getByRole('menuitem', { name: '编辑' });
    expect(item).toHaveClass('sd-pressable');
    expect(item).toHaveClass('data-[highlighted]:bg-surface-hover');
  });
});
