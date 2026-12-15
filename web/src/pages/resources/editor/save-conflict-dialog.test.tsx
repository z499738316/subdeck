import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { ResourceView } from '@/lib/contracts/generated';
import { formatDateTime } from '@/lib/format';
import { SaveConflictDialog, type SaveConflictDialogProps } from './save-conflict-dialog';

function serverResource(overrides: Partial<ResourceView> = {}): ResourceView {
  return {
    id: 7,
    slug: 'raw-7k2m9q1x',
    name: '服务端配置',
    kind: 'raw',
    ruleType: '',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    sourceUrl: 'https://secret.example/sub?token=hidden-token',
    sourceAutoUpdate: false,
    sourceInterval: 3600,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: null,
    tvbox: null,
    enabled: true,
    revision: 2,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T03:04:05.000Z',
    stats: {},
    content: '服务端正文不可展示',
    ...overrides,
  };
}

function dialogProps(overrides: Partial<SaveConflictDialogProps> = {}): SaveConflictDialogProps {
  return {
    open: true,
    onOpenChange: vi.fn(),
    localRevision: 1,
    serverResource: serverResource(),
    serverLoading: false,
    serverError: null,
    serverDeleted: false,
    reconflictedFrom: null,
    reloading: false,
    saveError: null,
    saving: false,
    onReload: vi.fn(),
    onOverwrite: vi.fn(),
    onRetryServer: vi.fn(),
    ...overrides,
  };
}

it('展示本地/服务端 revision、名称、更新时间与警告，按钮 DOM 顺序与视觉一致', () => {
  const props = dialogProps();
  render(<SaveConflictDialog {...props} />);
  const dialog = screen.getByTestId('editor-conflict');

  expect(within(dialog).getByText('资源已在其他地方被修改')).toBeInTheDocument();
  expect(
    within(dialog).getByText('继续保存会覆盖服务端的新版本，请选择处理方式。'),
  ).toBeInTheDocument();
  expect(dialog.textContent).toContain('本地草稿基于修订号 1');
  expect(dialog.textContent).toContain('服务端当前修订号 2');
  expect(dialog.textContent).toContain('服务端名称 服务端配置');
  expect(dialog.textContent).toContain(
    `服务端更新时间 ${formatDateTime('2026-01-02T03:04:05.000Z')}`,
  );
  expect(
    within(dialog).getByText('覆盖保存会丢弃服务端的新修改；重新加载会丢弃你当前的未保存修改。'),
  ).toBeInTheDocument();

  const cancel = within(dialog).getByRole('button', { name: '取消' });
  const reload = within(dialog).getByRole('button', { name: '重新加载' });
  const overwrite = within(dialog).getByRole('button', { name: '覆盖保存' });
  expect(cancel.compareDocumentPosition(reload) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(reload.compareDocumentPosition(overwrite) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(overwrite).not.toHaveFocus();
  expect(overwrite.className).toContain('max-md:w-full');
  expect(reload.className).toContain('max-md:w-full');
  expect(cancel.className).toContain('max-md:w-full');
  expect(dialog.querySelector('[data-testid="conflict-dialog-footer"]')?.className).toContain(
    'max-md:flex-col',
  );
  expect(dialog.querySelector('[data-testid="conflict-dialog-footer"]')?.className).toContain(
    'max-md:items-stretch',
  );
});

it('更新时间缺失时显示 —，且不渲染服务端正文/来源地址/密钥', () => {
  render(
    <SaveConflictDialog
      {...dialogProps({
        serverResource: serverResource({
          updatedAt: '',
          content: 'sensitive-body-token',
          sourceUrl: 'https://secret.example/?token=hidden-token',
        }),
      })}
    />,
  );
  expect(screen.getByTestId('conflict-server-updated-at').textContent).toBe('—');
  const text = document.body.textContent ?? '';
  expect(text).not.toContain('sensitive-body-token');
  expect(text).not.toContain('服务端正文不可展示');
  expect(text).not.toContain('hidden-token');
  expect(text).not.toContain('secret.example');
});

it('取消、重新加载、覆盖保存与重试回调可用', () => {
  const onOpenChange = vi.fn();
  const onReload = vi.fn();
  const onOverwrite = vi.fn();
  const props = dialogProps({ onOpenChange, onReload, onOverwrite });
  render(<SaveConflictDialog {...props} />);

  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
  fireEvent.click(screen.getByRole('button', { name: '覆盖保存' }));
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(onReload).toHaveBeenCalledTimes(1);
  expect(onOverwrite).toHaveBeenCalledTimes(1);
});

it('读取服务端状态中显示 role=status，禁用覆盖保存与重新加载但允许取消', () => {
  render(<SaveConflictDialog {...dialogProps({ serverLoading: true, serverResource: null })} />);
  expect(screen.getByRole('status')).toHaveTextContent('正在读取服务端最新状态…');
  expect(screen.getByRole('button', { name: '覆盖保存' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '重新加载' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '取消' })).toBeEnabled();
});

it('读取服务端状态失败显示可读错误与重试按钮，并禁用覆盖/重新加载', () => {
  const onRetryServer = vi.fn();
  render(
    <SaveConflictDialog
      {...dialogProps({
        serverResource: null,
        serverError: '网关错误',
        onRetryServer,
      })}
    />,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('读取服务端最新状态失败：网关错误');
  expect(screen.getByRole('button', { name: '覆盖保存' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '重新加载' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(onRetryServer).toHaveBeenCalledTimes(1);
});

it('GET 404 显示资源已删除并禁用覆盖/重新加载', () => {
  render(
    <SaveConflictDialog
      {...dialogProps({
        serverResource: null,
        serverDeleted: true,
      })}
    />,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('资源已被删除，无法覆盖保存，请返回列表。');
  expect(screen.getByRole('button', { name: '覆盖保存' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '重新加载' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: '重试' })).toBeNull();
});

it('再次冲突提示显示旧→新修订号并接收焦点', async () => {
  render(
    <SaveConflictDialog
      {...dialogProps({
        reconflictedFrom: 2,
        serverResource: serverResource({ revision: 3, name: '服务端 v3' }),
      })}
    />,
  );
  const alert = screen.getByRole('alert');
  expect(alert).toHaveTextContent(
    '服务端在你确认期间再次更新（修订号 2 → 3），尚未覆盖。请确认最新版本后重试。',
  );
  await waitFor(() => expect(alert).toHaveFocus());
  expect(screen.getByRole('button', { name: '覆盖保存' })).toBeEnabled();
  expect(screen.getByRole('button', { name: '重新加载' })).toBeEnabled();
});

it('覆盖非冲突失败显示保存失败文案且仍可重试', () => {
  render(<SaveConflictDialog {...dialogProps({ saveError: '请求参数校验未通过' })} />);
  expect(screen.getByRole('alert')).toHaveTextContent('保存失败：请求参数校验未通过');
  expect(screen.getByRole('button', { name: '覆盖保存' })).toBeEnabled();
});

it('保存中禁用关闭/Esc/全部按钮并显示覆盖保存中', () => {
  const onOpenChange = vi.fn();
  render(<SaveConflictDialog {...dialogProps({ saving: true, onOpenChange })} />);
  const dialog = screen.getByTestId('editor-conflict');
  expect(screen.queryByRole('button', { name: '关闭' })).toBeNull();
  expect(within(dialog).getByRole('status')).toHaveTextContent('正在覆盖保存…');
  expect(within(dialog).getByRole('button', { name: '取消' })).toBeDisabled();
  expect(within(dialog).getByRole('button', { name: '重新加载' })).toBeDisabled();
  expect(within(dialog).getByRole('button', { name: '覆盖保存中' })).toBeDisabled();
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(onOpenChange).not.toHaveBeenCalled();
});

it('重新加载中加载态禁用重新加载与覆盖保存', () => {
  render(<SaveConflictDialog {...dialogProps({ reloading: true })} />);
  expect(screen.getByRole('button', { name: '重新加载' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '覆盖保存' })).toBeDisabled();
});
