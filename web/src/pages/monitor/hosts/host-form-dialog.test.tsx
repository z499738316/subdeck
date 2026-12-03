import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HostFormDialog } from './host-form-dialog';
import { makeHost } from './hosts-test-fixtures';

function renderDialog(
  overrides: {
    host?: ReturnType<typeof makeHost> | null;
    hosts?: ReturnType<typeof makeHost>[];
    onSubmit?: ReturnType<typeof vi.fn>;
  } = {},
) {
  const onSubmit = overrides.onSubmit ?? vi.fn().mockResolvedValue(undefined);
  render(
    <HostFormDialog
      open
      host={overrides.host ?? null}
      hosts={overrides.hosts ?? []}
      onOpenChange={() => undefined}
      onSubmit={onSubmit as never}
    />,
  );
  return { onSubmit };
}

it('提交名称/分组/到期/标签（trim）', async () => {
  const user = userEvent.setup();
  const { onSubmit } = renderDialog();
  await user.type(screen.getByTestId('field-host-name'), '  debian-lab  ');
  await user.type(screen.getByTestId('field-host-group'), ' lab ');
  fireEvent.change(screen.getByTestId('field-host-expiry'), { target: { value: '2027-06-01' } });
  await user.type(screen.getByTestId('field-host-tag-input'), '主力{Enter}');
  await user.click(screen.getByRole('button', { name: '创建主机' }));
  await waitFor(() =>
    expect(onSubmit).toHaveBeenCalledWith({
      name: 'debian-lab',
      group: 'lab',
      expiresAt: '2027-06-01',
      tags: ['主力'],
    }),
  );
});

it('清空到期日期保存为 null', async () => {
  const user = userEvent.setup();
  const { onSubmit } = renderDialog();
  await user.type(screen.getByTestId('field-host-name'), 'host-a');
  fireEvent.change(screen.getByTestId('field-host-expiry'), { target: { value: '2027-06-01' } });
  await user.click(screen.getByRole('button', { name: '清空到期日期' }));
  expect(screen.getByTestId('field-host-expiry')).toHaveValue('');
  await user.click(screen.getByRole('button', { name: '创建主机' }));
  await waitFor(() =>
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ expiresAt: null })),
  );
});

it('日期越界与空名称就近报错，不提交', async () => {
  const user = userEvent.setup();
  const { onSubmit } = renderDialog();
  await user.click(screen.getByRole('button', { name: '创建主机' }));
  expect(screen.getByText('请输入主机名称')).toHaveAttribute('role', 'alert');
  expect(onSubmit).not.toHaveBeenCalled();

  await user.type(screen.getByTestId('field-host-name'), 'host-a');
  fireEvent.change(screen.getByTestId('field-host-expiry'), { target: { value: '2101-01-01' } });
  await user.click(screen.getByRole('button', { name: '创建主机' }));
  expect(screen.getByText('日期需在 1970/01/01–2100/12/31 之间')).toHaveAttribute('role', 'alert');
  expect(onSubmit).not.toHaveBeenCalled();
});

it('名称重复（不区分大小写）报错', async () => {
  const user = userEvent.setup();
  const { onSubmit } = renderDialog({ hosts: [makeHost({ id: 9, name: 'debian-lab' })] });
  await user.type(screen.getByTestId('field-host-name'), 'Debian-Lab');
  await user.click(screen.getByRole('button', { name: '创建主机' }));
  expect(screen.getByText('名称重复，请换一个')).toBeInTheDocument();
  expect(onSubmit).not.toHaveBeenCalled();
});

it('标签去重与超长就地报错', async () => {
  const user = userEvent.setup();
  renderDialog();
  const input = screen.getByTestId('field-host-tag-input');
  await user.type(input, '主力{Enter}');
  expect(screen.getByTestId('host-form-tag')).toHaveTextContent('主力');

  await user.type(input, '主力{Enter}');
  expect(screen.getByText('标签重复，请换一个')).toHaveAttribute('role', 'alert');

  fireEvent.change(input, { target: { value: 'a'.repeat(17) } });
  await user.click(screen.getByRole('button', { name: '添加' }));
  expect(screen.getByText('标签 1–16 个字符')).toBeInTheDocument();
});

it('最多 3 个标签后禁用输入，删除后恢复', async () => {
  const user = userEvent.setup();
  renderDialog();
  const input = screen.getByTestId('field-host-tag-input');
  await user.type(input, 'a{Enter}');
  await user.type(input, 'b{Enter}');
  await user.type(input, 'c{Enter}');
  expect(screen.getAllByTestId('host-form-tag')).toHaveLength(3);
  expect(input).toBeDisabled();
  expect(screen.getByText('最多 3 个标签；删除后可继续添加。')).toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: '移除标签：b' }));
  expect(input).not.toBeDisabled();
  expect(screen.getAllByTestId('host-form-tag')).toHaveLength(2);
});

it('提交失败保留对话框并显示 role=alert', async () => {
  const user = userEvent.setup();
  const onSubmit = vi.fn().mockRejectedValue(new Error('名称重复，请换一个'));
  renderDialog({ onSubmit });
  await user.type(screen.getByTestId('field-host-name'), 'host-a');
  await user.click(screen.getByRole('button', { name: '创建主机' }));
  expect(await screen.findByText('名称重复，请换一个')).toHaveAttribute('role', 'alert');
  expect(screen.getByTestId('dialog-host-form')).toBeInTheDocument();
});
