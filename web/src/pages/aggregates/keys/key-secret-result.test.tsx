import type { ComponentProps } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import { KeySecretResultDialog } from './key-secret-result';

vi.mock('@/lib/copy', () => ({ copyText: vi.fn() }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const SECRET = 'sk-test-secret-abcdefghijklmnopqrstuvwxyz';

function renderResult(overrides: Partial<ComponentProps<typeof KeySecretResultDialog>> = {}) {
  const onOpenChange = vi.fn();
  const onCopyLink = vi.fn(async () => '');
  const view = render(
    <KeySecretResultDialog
      open
      onOpenChange={onOpenChange}
      mode="create"
      keyId={9}
      keyName="手机"
      secret={SECRET}
      onCopyLink={onCopyLink}
      {...overrides}
    />,
  );
  return { onOpenChange, onCopyLink, view };
}

beforeEach(() => {
  vi.mocked(copyText).mockReset();
  vi.mocked(copyText).mockResolvedValue({ ok: true });
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.error).mockReset();
});

describe('一次性密钥结果', () => {
  it('默认掩码显示，明文不进入可见文本', () => {
    renderResult();
    expect(screen.getByRole('heading', { name: '密钥创建成功' })).not.toBeNull();
    const input = screen.getByLabelText('新访问密钥（掩码）') as HTMLInputElement;
    expect(input.value).not.toBe(SECRET);
    expect(input.value).toMatch(/^•+$/);
    expect(window.document.body.textContent).not.toContain(SECRET);
  });

  it('眼睛切换显示/隐藏明文并维护 aria-pressed', () => {
    renderResult();
    fireEvent.click(screen.getByRole('button', { name: '显示访问密钥' }));
    const input = screen.getByLabelText('新访问密钥') as HTMLInputElement;
    expect(input.value).toBe(SECRET);
    expect(screen.getByRole('button', { name: '隐藏访问密钥' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: '隐藏访问密钥' }));
    expect((screen.getByLabelText('新访问密钥（掩码）') as HTMLInputElement).value).not.toBe(
      SECRET,
    );
  });

  it('复制密钥使用敏感剪贴板并 toast 复制成功', async () => {
    renderResult();
    fireEvent.click(screen.getByRole('button', { name: '复制' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(SECRET, { sensitive: true }));
    expect(toast.success).toHaveBeenCalledWith('复制成功');
  });

  it('轮换结果提示旧值立即失效', () => {
    renderResult({ mode: 'rotate', secret: '' });
    expect(screen.getByRole('heading', { name: '密钥轮换成功' })).not.toBeNull();
    expect(screen.getByText('旧值立即失效，使用旧值的客户端需要更新。')).not.toBeNull();
  });

  it('复印受保护链接需二次确认，文案含审计提示', async () => {
    const { onCopyLink } = renderResult();
    fireEvent.click(screen.getByRole('button', { name: '复制受保护链接' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('链接包含访问密钥，请勿公开分享；复制会写入审计。');
    fireEvent.click(within(dialog).getByRole('button', { name: '复制链接' }));
    await waitFor(() => expect(onCopyLink).toHaveBeenCalledWith(9));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('复制链接失败留在确认框内并可重试', async () => {
    const onCopyLink = vi.fn(async () => '生成链接失败');
    renderResult({ onCopyLink });
    fireEvent.click(screen.getByRole('button', { name: '复制受保护链接' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '复制链接' }));
    expect(await within(dialog).findByText('生成链接失败')).not.toBeNull();
    expect(screen.getByRole('alertdialog')).not.toBeNull();
  });
});

describe('一次性密钥结果 · 订阅聚合链接', () => {
  it('订阅聚合转交格式选择弹窗时不直接调用复制确认', () => {
    const onRequestLink = vi.fn();
    const { onCopyLink } = renderResult({ onRequestLink });
    fireEvent.click(screen.getByRole('button', { name: '复制受保护链接' }));
    expect(onRequestLink).toHaveBeenCalledWith(9, '手机');
    expect(onCopyLink).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('一次性密钥结果 · 关闭确认', () => {
  it('未复制密钥关闭时二次确认，取消留在结果', async () => {
    const { onOpenChange } = renderResult();
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('尚未复制密钥，确定关闭？');
    expect(dialog.textContent).toContain('关闭后密钥值从内存清除');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('确认关闭后触发 onOpenChange(false)', async () => {
    const { onOpenChange } = renderResult();
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '仍然关闭' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('复制过密钥后完成直接关闭', async () => {
    const { onOpenChange } = renderResult();
    fireEvent.click(screen.getByRole('button', { name: '复制' }));
    await waitFor(() => expect(copyText).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('一次性密钥结果 · 边界', () => {
  it('响应未返回明文时不伪造，显示说明', () => {
    renderResult({ secret: '' });
    expect(screen.getByTestId('key-secret-missing').textContent).toContain(
      '未返回密钥值，请在列表中复制受保护链接。',
    );
    expect(screen.queryByRole('button', { name: '复制' })).toBeNull();
  });

  it('关闭后明文与结果对话框不再出现在 DOM', () => {
    const { view } = renderResult();
    view.rerender(
      <KeySecretResultDialog
        open={false}
        onOpenChange={vi.fn()}
        mode="create"
        keyId={9}
        keyName="手机"
        secret={SECRET}
        onCopyLink={vi.fn(async () => '')}
      />,
    );
    expect(screen.queryByTestId('dialog-key-secret')).toBeNull();
    expect(window.document.body.textContent).not.toContain(SECRET);
  });
});
