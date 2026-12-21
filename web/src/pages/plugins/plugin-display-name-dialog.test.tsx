import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/errors';
import { makeDetail, makeSummary } from '@/test/plugin-fixtures';

const mocks = vi.hoisted(() => ({
  extensionsPlugins: vi.fn(),
  extensionPlugin: vi.fn(),
  updatePluginHostDisplayName: vi.fn(),
}));
const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  dismissAll: vi.fn(),
}));
vi.mock('@/lib/api', () => ({ api: mocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMock }));

import { PluginDisplayNameDialog } from './plugin-display-name-dialog';

function renderDialog(props: Partial<Parameters<typeof PluginDisplayNameDialog>[0]> = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } },
  });
  const onClose = props.onClose ?? vi.fn();
  const onOpenChange = props.onOpenChange ?? vi.fn();
  const view = render(
    <QueryClientProvider client={client}>
      <PluginDisplayNameDialog
        open={props.open ?? true}
        onOpenChange={onOpenChange}
        plugin={
          props.plugin !== undefined
            ? props.plugin
            : makeSummary({ id: 'zz-dn', name: '默认名插件' })
        }
        onClose={onClose}
      />
    </QueryClientProvider>,
  );
  return { onClose, onOpenChange, unmount: view.unmount };
}

beforeEach(() => {
  vi.clearAllMocks();
});

it('打开聚焦输入框、占位符为 manifest 名；未变化时保存禁用（AC-12）', async () => {
  renderDialog();
  const input = await screen.findByTestId('plugin-display-name-input');
  await waitFor(() => expect(input).toHaveFocus());
  expect(input).toHaveAttribute('placeholder', '默认名插件');
  expect(input).toHaveAttribute('maxlength', '60');
  expect(screen.getByTestId('plugin-display-name-submit')).toBeDisabled();
  expect(screen.getByTestId('dialog-plugin-display-name')).toHaveTextContent('编辑显示名');
  expect(screen.getByTestId('dialog-plugin-display-name')).toHaveTextContent(
    '默认名插件 · v1.0.0 · 插件 ID zz-dn',
  );
});

it('已设显示名时打开全选；输入新名提交并 toast「显示名更新」+ onClose（AC-01 组件层）', async () => {
  const { onClose } = renderDialog({
    plugin: makeSummary({ id: 'zz-dn2', name: '原名插件', displayName: '当前显示名' }),
  });
  const input = await screen.findByTestId('plugin-display-name-input');
  await waitFor(() => expect(input).toHaveValue('当前显示名'));
  fireEvent.change(input, { target: { value: '新显示名' } });
  fireEvent.click(screen.getByTestId('plugin-display-name-submit'));
  await waitFor(() =>
    expect(mocks.updatePluginHostDisplayName).toHaveBeenCalledWith('zz-dn2', {
      displayName: '新显示名',
    }),
  );
  await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('显示名更新'));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
});

it('422 字段错误行内显示、保留输入、不弹 toast、可重试（AC-04 组件层）', async () => {
  mocks.updatePluginHostDisplayName
    .mockRejectedValueOnce(
      new ApiError({
        status: 422,
        code: 'invalid_params',
        message: '参数不合法',
        fieldErrors: [
          { path: 'body.displayName', message: '显示名不能包含控制字符、零宽或双向控制字符' },
        ],
      }),
    )
    .mockResolvedValueOnce({ data: makeDetail({ id: 'zz-dn3' }) });
  const { onClose } = renderDialog({
    plugin: makeSummary({ id: 'zz-dn3', name: '默认名' }),
  });
  const input = await screen.findByTestId('plugin-display-name-input');
  fireEvent.change(input, { target: { value: '坏​名字' } });
  fireEvent.click(screen.getByTestId('plugin-display-name-submit'));
  const fieldError = await screen.findByTestId('plugin-display-name-field-error');
  expect(fieldError).toHaveTextContent('显示名不能包含控制字符、零宽或双向控制字符');
  expect(input).toHaveValue('坏​名字');
  expect(input).toHaveAttribute('aria-invalid', 'true');
  expect(toastMock.success).not.toHaveBeenCalled();
  expect(toastMock.error).not.toHaveBeenCalled();
  expect(screen.queryByTestId('plugin-display-name-form-error')).toBeNull();
  // 修正后重试成功。
  fireEvent.change(input, { target: { value: '干净名字' } });
  fireEvent.click(screen.getByTestId('plugin-display-name-submit'));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(screen.queryByTestId('plugin-display-name-field-error')).toBeNull();
});

it('非字段错误（500）显示「保存失败 · …」表单错误并保留输入（02-ui §3）', async () => {
  mocks.updatePluginHostDisplayName.mockRejectedValueOnce(
    new ApiError({ status: 500, code: 'internal', message: '服务暂时不可用' }),
  );
  renderDialog({ plugin: makeSummary({ id: 'zz-dn4', name: '默认名' }) });
  const input = await screen.findByTestId('plugin-display-name-input');
  fireEvent.change(input, { target: { value: '表单错误名' } });
  fireEvent.click(screen.getByTestId('plugin-display-name-submit'));
  const formError = await screen.findByTestId('plugin-display-name-form-error');
  expect(formError).toHaveTextContent('保存失败');
  expect(screen.queryByTestId('plugin-display-name-field-error')).toBeNull();
  expect(input).toHaveValue('表单错误名');
  expect(toastMock.error).not.toHaveBeenCalled();
});

it('提交中禁用交互并隐藏关闭（02-ui §3）', async () => {
  let resolveSubmit!: (value: unknown) => void;
  mocks.updatePluginHostDisplayName.mockReturnValue(
    new Promise((done) => {
      resolveSubmit = done;
    }),
  );
  const { onClose } = renderDialog({ plugin: makeSummary({ id: 'zz-dn5', name: '默认名' }) });
  const input = await screen.findByTestId('plugin-display-name-input');
  fireEvent.change(input, { target: { value: '提交中名' } });
  fireEvent.click(screen.getByTestId('plugin-display-name-submit'));
  const submit = screen.getByTestId('plugin-display-name-submit');
  await waitFor(() => expect(submit).toBeDisabled());
  expect(submit).toHaveTextContent('保存中');
  expect(screen.getByTestId('plugin-display-name-cancel')).toBeDisabled();
  expect(input).toBeDisabled();
  resolveSubmit({ data: makeDetail({ id: 'zz-dn5' }) });
  await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('显示名更新'));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
});

it('取消（onOpenChange(false)）不写数据；插件不存在时仅「插件不存在」+「关闭」', async () => {
  const { onOpenChange, onClose, unmount } = renderDialog({
    plugin: makeSummary({ id: 'zz-dn6', name: '默认名' }),
  });
  await screen.findByTestId('plugin-display-name-input');
  fireEvent.click(screen.getByTestId('plugin-display-name-cancel'));
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(mocks.updatePluginHostDisplayName).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  unmount();

  const { onOpenChange: onOpenChange2 } = renderDialog({ plugin: null });
  expect(screen.getByText('插件不存在')).toBeInTheDocument();
  expect(screen.queryByTestId('plugin-display-name-input')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '关闭' }));
  expect(onOpenChange2).toHaveBeenCalledWith(false);
});
