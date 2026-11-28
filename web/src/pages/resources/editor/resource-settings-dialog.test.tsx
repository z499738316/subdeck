import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResourceDetail } from '@/lib/api-types';
import { formFromResource, type EditorForm } from './editor-schema';
import {
  ResourceSettingsDialog,
  type ResourceSettingsDialogProps,
} from './resource-settings-dialog';

const resource = {
  id: 7,
  slug: 'raw-7k2m9q1x',
  name: '演示配置',
  kind: 'raw',
  ruleType: '',
  behavior: 'classical',
  format: 'text',
  interval: 86400,
  description: '',
  sourceUrl: '',
  sourceAutoUpdate: false,
  sourceInterval: 3600,
  sourceSyncedAt: '',
  sourceCheckedAt: '',
  sourceError: '',
  ai: null,
  tvbox: null,
  enabled: true,
  revision: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  stats: { hasAccessToken: true },
} as ResourceDetail;

function dialogProps(
  overrides: Partial<ResourceSettingsDialogProps> = {},
): ResourceSettingsDialogProps {
  return {
    open: true,
    onOpenChange: vi.fn(),
    resource,
    form: formFromResource(resource),
    saving: false,
    submitError: null,
    fieldErrors: {},
    onSubmit: vi.fn(async () => true),
    onSynced: vi.fn(async () => undefined),
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ResourceSettingsDialog 不再提供资源发布控件', () => {
  it('没有公开地址、复制链接与访问密钥区，并提示公开链接在聚合页创建', () => {
    render(<ResourceSettingsDialog {...dialogProps()} />);

    expect(screen.queryByTestId('field-public-address')).toBeNull();
    expect(screen.queryByTestId('action-copy-public-address')).toBeNull();
    expect(screen.queryByRole('button', { name: '复制公开地址' })).toBeNull();
    expect(screen.queryByRole('button', { name: '复制受保护链接' })).toBeNull();
    expect(screen.queryByRole('switch', { name: '启用访问密钥' })).toBeNull();
    expect(screen.queryByTestId('field-access-token')).toBeNull();
    expect(document.body.querySelector('input[type="password"]')).toBeNull();
    expect(screen.queryByText(/公开地址/)).toBeNull();
    expect(screen.getByText(/公开链接与访问密钥请在聚合页创建/)).not.toBeNull();
    expect(document.body.innerHTML).not.toContain('/raw/');
  });

  it('保存设置只提交表单字段，不携带访问密钥动作', async () => {
    const onSubmit = vi.fn(async (_patch: Partial<EditorForm>) => true);
    const onOpenChange = vi.fn();
    render(<ResourceSettingsDialog {...dialogProps({ onSubmit, onOpenChange })} />);

    fireEvent.change(screen.getByTestId('field-name'), { target: { value: '新名称' } });
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ name: '新名称' });
    expect(onSubmit.mock.calls[0]).toHaveLength(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('名称清空时阻止提交并显示字段错误', async () => {
    const onSubmit = vi.fn(async () => true);
    render(<ResourceSettingsDialog {...dialogProps({ onSubmit })} />);

    fireEvent.change(screen.getByTestId('field-name'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));

    expect(await screen.findByText('名称不能为空')).not.toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
