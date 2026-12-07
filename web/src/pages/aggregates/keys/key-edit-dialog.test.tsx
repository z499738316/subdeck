import type { ComponentProps } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AggregateKeyUpdate, AggregateKeyView } from '@/lib/contracts/generated';
import { ApiError } from '@/lib/errors';
import { KeyEditDialog } from './key-edit-dialog';

function keyView(overrides: Partial<AggregateKeyView> = {}): AggregateKeyView {
  return {
    id: 3,
    name: '手机',
    remark: '客厅',
    mask: 'sk-…abcd',
    enabled: true,
    isLegacy: false,
    lastUsedAt: null,
    requestCount: 0,
    createdAt: '2026-12-01T12:00:00Z',
    quota: { enabled: true, rpm: 60, tpm: 200000, concurrency: 4 },
    ...overrides,
  };
}

function renderDialog(overrides: Partial<ComponentProps<typeof KeyEditDialog>> = {}) {
  const onSave = vi.fn(async (_input: AggregateKeyUpdate) => undefined);
  const onRotate = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <KeyEditDialog
      open
      onOpenChange={onOpenChange}
      keyView={keyView()}
      aggregateName="家庭 AI 聚合"
      isAi
      names={['手机']}
      pending={false}
      onSave={onSave}
      onRotate={onRotate}
      {...overrides}
    />,
  );
  return { onSave, onRotate, onOpenChange };
}

describe('编辑密钥对话框', () => {
  it('回填名称/备注/配额，只显示掩码且没有密钥值输入', () => {
    renderDialog();
    expect(screen.getByLabelText(/^名称/)).toHaveValue('手机');
    expect(screen.getByLabelText(/^备注/)).toHaveValue('客厅');
    expect(screen.getByLabelText(/^RPM/)).toHaveValue('60');
    expect(screen.getByLabelText(/^TPM/)).toHaveValue('200000');
    expect(screen.getByLabelText(/^并发/)).toHaveValue('4');
    expect(document.body.textContent).toContain('sk-…abcd');
    expect(document.body.textContent).toContain('密钥值不可编辑；需要更换时轮换。');
    expect(document.querySelector('input[type="password"]')).toBeNull();
  });

  it('保存只提交名称/备注/配额，不提交密钥值', () => {
    const { onSave } = renderDialog();
    fireEvent.change(screen.getByLabelText(/^名称/), { target: { value: '平板' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(onSave).toHaveBeenCalledWith({
      name: '平板',
      remark: '客厅',
      quota: { enabled: true, rpm: 60, tpm: 200000, concurrency: 4 },
    });
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('value');
  });

  it('非 AI 不显示配额分区，也不提交配额', () => {
    const { onSave } = renderDialog({
      isAi: false,
      keyView: keyView({ quota: null }),
    });
    expect(screen.queryByRole('group', { name: 'AI 配额' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(onSave).toHaveBeenCalledWith({ name: '手机', remark: '客厅' });
  });

  it('轮换入口关闭编辑框并交给面板确认', () => {
    const { onRotate, onOpenChange } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: '轮换' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onRotate).toHaveBeenCalledWith(expect.objectContaining({ id: 3 }));
  });
});

describe('编辑密钥对话框错误', () => {
  it('空名称本地阻断且不保存', () => {
    const { onSave } = renderDialog();
    fireEvent.change(screen.getByLabelText(/^名称/), { target: { value: '  ' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(screen.getByText('名称不能为空')).not.toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('服务端字段错误就近显示并保留输入', async () => {
    const error = new ApiError({
      message: '冲突',
      status: 409,
      fieldErrors: [{ path: 'body.name', message: '同名密钥已存在' }],
    });
    const onSave = vi.fn(async () => {
      throw error;
    });
    renderDialog({ onSave });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(await screen.findByText('同名密钥已存在')).not.toBeNull();
    expect(screen.getByLabelText(/^名称/)).toHaveValue('手机');
  });

  it('关闭保存中阻止关闭', () => {
    const { onOpenChange } = renderDialog({ pending: true });
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
