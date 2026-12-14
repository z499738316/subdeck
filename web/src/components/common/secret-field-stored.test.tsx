import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StoredSecret } from './secret-field-stored';

describe('StoredSecret 清除动作', () => {
  it('未提供 onClear 时只保留轮换，不渲染清除按钮和清除确认框', () => {
    render(<StoredSecret label="已保存的访问密钥" onRotate={vi.fn()} />);
    expect(screen.getByRole('button', { name: '轮换' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '清除' })).not.toBeInTheDocument();
    expect(screen.queryByText('清除访问密钥？')).not.toBeInTheDocument();
  });

  it('提供 onClear 时确认后才调用一次并关闭确认框', async () => {
    const onClear = vi.fn();
    const user = userEvent.setup();
    render(<StoredSecret label="已保存的访问密钥" onRotate={vi.fn()} onClear={onClear} />);

    await user.click(screen.getByRole('button', { name: '清除' }));
    expect(screen.getByRole('alertdialog', { name: '清除访问密钥？' })).toBeInTheDocument();
    expect(onClear).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '清除密钥' }));
    expect(onClear).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });
});

describe('StoredSecret 复制与轮换', () => {
  it('复制在前、轮换与清除在后；轮换确认文案符合统一口径且不触发复制', async () => {
    const onRotate = vi.fn();
    const onCopyLink = vi.fn();
    const user = userEvent.setup();
    render(
      <StoredSecret
        label="已保存的访问密钥"
        onRotate={onRotate}
        onClear={vi.fn()}
        onCopyLink={onCopyLink}
      />,
    );

    const labels = screen.getAllByRole('button').map((button) => button.textContent?.trim());
    expect(labels.slice(0, 3)).toEqual(['复制受保护链接', '轮换', '清除']);

    await user.click(screen.getByRole('button', { name: '轮换' }));
    const dialog = screen.getByRole('alertdialog', { name: '轮换访问密钥？' });
    expect(dialog.textContent).toContain(
      '旧密钥立即失效；已分发链接和客户端需要更新。新密钥只显示一次。',
    );
    expect(onRotate).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '轮换密钥' }));
    expect(onRotate).toHaveBeenCalledTimes(1);
    expect(onCopyLink).not.toHaveBeenCalled();
  });

  it('copyDisabledReason 只禁用复制，轮换仍可用，并暴露原因与重试', async () => {
    const onRetry = vi.fn();
    const user = userEvent.setup();
    render(
      <StoredSecret
        label="已保存的访问密钥"
        copyDisabledReason="保存后可用"
        onCopyRetry={onRetry}
        onCopyLink={vi.fn()}
        onRotate={vi.fn()}
      />,
    );

    const copy = screen.getByRole('button', { name: '复制受保护链接' });
    const rotate = screen.getByRole('button', { name: '轮换' });
    expect(copy).toBeDisabled();
    expect(rotate).toBeEnabled();
    const reason = screen.getByText('保存后可用');
    expect(copy).toHaveAttribute('aria-describedby', reason.id);
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
