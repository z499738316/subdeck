import type { ComponentProps } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/errors';
import { KeyCreateDialog } from './key-create-dialog';

function renderDialog(overrides: Partial<ComponentProps<typeof KeyCreateDialog>> = {}) {
  const onCreate = vi.fn(async () => undefined);
  render(
    <KeyCreateDialog
      open
      onOpenChange={vi.fn()}
      aggregateName="家庭 AI 聚合"
      isAi={false}
      names={[]}
      pending={false}
      onCreate={onCreate}
      {...overrides}
    />,
  );
  return { onCreate };
}

function type(label: RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function typeSecret(value: string) {
  const input = document.querySelector<HTMLInputElement>('input#key-create-value');
  if (!input) throw new Error('missing secret input');
  fireEvent.change(input, { target: { value } });
}

describe('新建密钥对话框', () => {
  it('非 AI 不渲染配额分区，提交 trim 后的名称/备注/密钥值', async () => {
    const { onCreate } = renderDialog();
    expect(screen.queryByRole('group', { name: /AI 配额/ })).toBeNull();
    type(/^名称/, '  手机  ');
    type(/^备注/, '  客厅  ');
    typeSecret('abcdefghijklmnop');
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    expect(onCreate).toHaveBeenCalledWith({
      name: '手机',
      remark: '客厅',
      value: 'abcdefghijklmnop',
    });
  });

  it('本地校验空名称、同名与短密钥且不提交', () => {
    const { onCreate } = renderDialog({ names: ['手机'] });
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    expect(screen.getByText('名称不能为空')).not.toBeNull();
    type(/^名称/, '手机');
    typeSecret('123');
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    expect(screen.getByText('同名密钥已存在')).not.toBeNull();
    expect(screen.getByText('密钥需为 16–128 个字符')).not.toBeNull();
    expect(onCreate).not.toHaveBeenCalled();
  });
});

describe('新建密钥对话框 · AI 配额', () => {
  it('AI 配额默认关闭且输入禁用；开启填 60/200000/4', () => {
    renderDialog({ isAi: true });
    const group = screen.getByRole('group', { name: 'AI 配额' });
    expect(group.textContent).toContain('关闭时不检查、不计数。');
    for (const label of [/^RPM/, /^TPM/, /^并发/]) {
      expect(screen.getByLabelText(label)).toBeDisabled();
    }
    fireEvent.click(screen.getByRole('switch', { name: '启用 AI 配额' }));
    expect(screen.getByLabelText(/^RPM/)).toHaveValue('60');
    expect(screen.getByLabelText(/^TPM/)).toHaveValue('200000');
    expect(screen.getByLabelText(/^并发/)).toHaveValue('4');
    expect(screen.getByLabelText(/^RPM/)).not.toBeDisabled();
  });

  it('AI 配额开启但三项全空时组级报错且不提交', () => {
    const { onCreate } = renderDialog({ isAi: true });
    type(/^名称/, '手机');
    fireEvent.click(screen.getByRole('switch', { name: '启用 AI 配额' }));
    for (const label of [/^RPM/, /^TPM/, /^并发/]) {
      type(label, '');
    }
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    expect(screen.getByText('至少填写一项配额，或关闭配额')).not.toBeNull();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('AI 合法配额随创建提交', () => {
    const { onCreate } = renderDialog({ isAi: true, names: ['手机'] });
    type(/^名称/, '平板');
    fireEvent.click(screen.getByRole('switch', { name: '启用 AI 配额' }));
    type(/^RPM/, '30');
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    expect(onCreate).toHaveBeenCalledWith({
      name: '平板',
      remark: '',
      value: undefined,
      quota: { enabled: true, rpm: 30, tpm: 200000, concurrency: 4 },
    });
  });
});

describe('新建密钥对话框 · 服务端错误', () => {
  it('服务端字段错误就近显示且保留输入', async () => {
    const error = new ApiError({
      message: '保存失败',
      status: 409,
      fieldErrors: [{ path: 'body.name', message: '同名密钥已存在' }],
    });
    const onCreate = vi.fn(async () => {
      throw error;
    });
    renderDialog({ onCreate, names: [] });
    type(/^名称/, '手机');
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    expect(await screen.findByText('同名密钥已存在')).not.toBeNull();
    expect(screen.getByLabelText(/^名称/)).toHaveValue('手机');
  });

  it('未知服务端错误显示表单级 alert', async () => {
    const onCreate = vi.fn(async () => {
      throw new Error('网络连接失败');
    });
    renderDialog({ onCreate });
    type(/^名称/, '手机');
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    const alerts = await screen.findAllByRole('alert');
    expect(alerts.some((node) => node.textContent?.includes('网络连接失败'))).toBe(true);
  });
});
