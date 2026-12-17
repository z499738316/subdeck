import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResourceView } from '@/lib/contracts/generated';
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
  stats: {},
  content: '',
} as ResourceView;

function syncMock(overrides: Partial<ResourceSettingsDialogProps['sync']> = {}) {
  return {
    confirmOpen: false,
    setConfirmOpen: vi.fn(),
    syncing: false,
    error: null,
    run: vi.fn(async () => undefined),
    ...overrides,
  };
}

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
    sync: syncMock(),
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

describe('ResourceSettingsDialog 只读标识与字段错误（R19）', () => {
  it('展示只读内部标识、固定提示与字段错误，同步间隔默认 6 小时并说明重试', () => {
    const form = formFromResource({ ...resource, sourceInterval: 0 });
    expect(form.sourceIntervalMinutes).toBe(360);
    render(
      <ResourceSettingsDialog
        {...dialogProps({
          form,
          fieldErrors: { slug: '公开链接创建后不可修改' },
        })}
      />,
    );
    const slug = screen.getByTestId('field-slug') as HTMLInputElement;
    expect(slug.readOnly).toBe(true);
    expect(slug.value).toBe('raw-7k2m9q1x');
    expect(slug.title).toBe('raw-7k2m9q1x');
    expect(screen.getByText('创建后固定，不可修改。')).toBeInTheDocument();
    expect(screen.getByText('公开链接创建后不可修改')).toBeInTheDocument();
    expect(screen.getByText('5–43200 分钟；失败按同间隔重试。')).toBeInTheDocument();
    expect(
      screen.getByText('按间隔抓取来源并生成新版本；失败后按此间隔重试。'),
    ).toBeInTheDocument();
    expect((screen.getByTestId('field-source-interval') as HTMLInputElement).value).toBe('360');
  });
});

describe('ResourceSettingsDialog 立即同步', () => {
  it('无来源地址时仍禁用并提示「先保存来源地址」', () => {
    render(<ResourceSettingsDialog {...dialogProps()} />);

    const button = screen.getByTestId('action-sync-source');
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('立即同步');
    expect(screen.getByText('先保存来源地址')).toBeInTheDocument();
  });

  it('有来源地址时点击「立即同步」打开确认框', () => {
    const sync = syncMock();
    render(
      <ResourceSettingsDialog
        {...dialogProps({
          resource: { ...resource, sourceUrl: 'https://upstream.example/a.txt' },
          sync,
        })}
      />,
    );

    const button = screen.getByTestId('action-sync-source');
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(sync.setConfirmOpen).toHaveBeenCalledWith(true);
    expect(sync.run).not.toHaveBeenCalled();
  });

  it('同步失败保留行内「同步失败：…」提示', () => {
    render(<ResourceSettingsDialog {...dialogProps({ sync: syncMock({ error: '来源超时' }) })} />);

    expect(screen.getByText('同步失败：来源超时')).toBeInTheDocument();
  });

  it('设置弹窗关闭时，工具栏触发的同步确认框仍可渲染', () => {
    render(
      <ResourceSettingsDialog
        {...dialogProps({
          open: false,
          sync: syncMock({ confirmOpen: true }),
        })}
      />,
    );

    const confirm = screen.getByRole('alertdialog');
    expect(confirm).toHaveTextContent('立即从来源同步？');
    expect(confirm).toHaveTextContent('开始同步');
  });
});
