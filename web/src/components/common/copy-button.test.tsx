import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CopyButton, ProtectedCopyButton } from './copy-button';
import type { ProtectedCopyController } from './use-protected-copy';

function controller(overrides: Partial<ProtectedCopyController> = {}): ProtectedCopyController {
  return {
    loading: false,
    error: '',
    protectedMode: true,
    confirmOpen: false,
    setConfirmOpen: vi.fn(),
    requestCopy: vi.fn(),
    confirmCopy: vi.fn(),
    retry: vi.fn(),
    disabled: false,
    disabledReason: '',
    reasonId: 'copy-reason',
    reasonTone: 'muted',
    ...overrides,
  };
}

describe('CopyButton 可访问名称', () => {
  it('对象名统一用单个全角冒号分隔', () => {
    const { unmount } = render(<CopyButton label="复制链接" objectLabel="测试聚合" />);
    expect(screen.getByRole('button', { name: '复制链接：测试聚合' })).toBeInTheDocument();
    unmount();

    render(<CopyButton label="复制链接" objectLabel="：测试聚合：" />);
    expect(screen.getByRole('button', { name: '复制链接：测试聚合' })).toBeInTheDocument();
  });

  it('无对象名时只保留动作', () => {
    render(<CopyButton label="复制" />);
    expect(screen.getByRole('button', { name: '复制' })).toBeInTheDocument();
  });
});

describe('ProtectedCopyButton 可访问名称', () => {
  it('受保护模式与公开模式都只有一个分隔符', () => {
    const { unmount } = render(
      <ProtectedCopyButton
        copy={controller()}
        protectedLabel="复制受保护链接"
        publicLabel="复制链接"
        objectLabel="测试聚合"
        iconOnly
        data-testid="protected-copy"
      />,
    );
    expect(screen.getByTestId('protected-copy')).toHaveAccessibleName('复制受保护链接：测试聚合');
    unmount();

    render(
      <ProtectedCopyButton
        copy={controller({ protectedMode: false })}
        protectedLabel="复制受保护链接"
        publicLabel="复制链接"
        objectLabel="测试聚合"
        iconOnly
        data-testid="public-copy"
      />,
    );
    expect(screen.getByTestId('public-copy')).toHaveAccessibleName('复制链接：测试聚合');
  });
});
