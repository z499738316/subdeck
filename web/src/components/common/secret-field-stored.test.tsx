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
