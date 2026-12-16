import { describe, expect, it, vi } from 'vitest';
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

it('头部说明与实际搜索/筛选能力一致', () => {
  renderDialog();
  expect(screen.getByText('名称、分组、到期与标签用于列表搜索与筛选。')).toBeInTheDocument();
  expect(screen.queryByText(/只影响卡片展示/)).not.toBeInTheDocument();
});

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

function renderEdit(
  overrides: Partial<ReturnType<typeof makeHost>> = {},
  onSubmit = vi.fn().mockResolvedValue(undefined),
) {
  const host = makeHost({ expiresAt: '2099-12-31', ...overrides });
  render(
    <HostFormDialog
      open
      host={host}
      hosts={[host]}
      onOpenChange={() => undefined}
      onSubmit={onSubmit as never}
    />,
  );
  return { host, onSubmit };
}

describe('编辑态自动升级 基础', () => {
  it('创建态不渲染自动升级行，输入体不含 autoUpdate', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderDialog();
    expect(screen.queryByTestId('host-form-auto-update')).not.toBeInTheDocument();
    await user.type(screen.getByTestId('field-host-name'), 'new-host');
    await user.click(screen.getByRole('button', { name: '创建主机' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty('autoUpdate');
  });

  it('编辑态默认关：开关与风险文案，aria-label 含主机名', () => {
    renderEdit();
    expect(screen.getByTestId('host-form-auto-update')).toBeInTheDocument();
    const toggle = screen.getByTestId('field-host-auto-update');
    expect(toggle).toHaveAttribute('role', 'switch');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toHaveAttribute('aria-label', '自动升级：debian-lab');
    expect(screen.getByTestId('host-form-auto-update-hint')).toHaveTextContent(
      '开启后采集器会在后台下载并替换自身二进制（以 root 权限运行）；失败保留旧版本。',
    );
  });

  it('编辑态已有开关开：初值为开', () => {
    renderEdit({ autoUpdate: true });
    expect(screen.getByTestId('field-host-auto-update')).toHaveAttribute('aria-checked', 'true');
  });
});

describe('编辑态自动升级 保存 gate', () => {
  it('off→on 保存：先弹确认且不提交；取消回退开关且整单不提交', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderEdit();
    const toggle = screen.getByTestId('field-host-auto-update');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');

    await user.click(screen.getByRole('button', { name: '保存修改' }));
    const dialog = await screen.findByTestId('dialog-host-auto-update');
    expect(dialog).toHaveTextContent('开启自动升级？');
    expect(onSubmit).not.toHaveBeenCalled();
    const cancel = screen.getByTestId('host-auto-update-cancel');
    await waitFor(() => expect(cancel).toHaveFocus());
    await user.click(cancel);
    await waitFor(() =>
      expect(screen.queryByTestId('dialog-host-auto-update')).not.toBeInTheDocument(),
    );
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByTestId('field-host-auto-update')).toHaveAttribute('aria-checked', 'false');

    await user.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ autoUpdate: false });
    expect(screen.queryByTestId('dialog-host-auto-update')).not.toBeInTheDocument();
  });

  it('off→on 确认：同次提交 autoUpdate:true 与其它字段', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderEdit();
    await user.click(screen.getByTestId('field-host-auto-update'));
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    await user.click(await screen.findByTestId('host-auto-update-confirm'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toEqual({
      name: 'debian-lab',
      group: 'lab',
      expiresAt: '2099-12-31',
      tags: ['主力', '200 Mbps', 'lab'],
      autoUpdate: true,
      alertEnabled: false,
      alertCpuPct: 90,
      alertMemoryPct: 90,
      alertDiskPct: 90,
      alertLoadPerCore: 2,
      alertDurationMinutes: 5,
    });
  });
});

describe('编辑态自动升级 同值与关闭', () => {
  it('on→off 保存：不弹确认，提交 autoUpdate:false', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderEdit({ autoUpdate: true });
    await user.click(screen.getByTestId('field-host-auto-update'));
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    expect(screen.queryByTestId('dialog-host-auto-update')).not.toBeInTheDocument();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ autoUpdate: false });
  });

  it('同值开→开保存：不弹确认，提交当前值', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderEdit({ autoUpdate: true });
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    expect(screen.queryByTestId('dialog-host-auto-update')).not.toBeInTheDocument();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ autoUpdate: true });
  });
});

describe('编辑态自动升级 校验与失败', () => {
  it('字段校验失败不弹确认', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderEdit();
    await user.click(screen.getByTestId('field-host-auto-update'));
    await user.clear(screen.getByTestId('field-host-name'));
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    expect(screen.getByText('请输入主机名称')).toHaveAttribute('role', 'alert');
    expect(screen.queryByTestId('dialog-host-auto-update')).not.toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('确认后保存失败：确认框关闭、表单 alert、开关保持开', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockRejectedValue(new Error('名称重复，请换一个'));
    renderEdit({}, onSubmit);
    await user.click(screen.getByTestId('field-host-auto-update'));
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    await user.click(await screen.findByTestId('host-auto-update-confirm'));
    expect(await screen.findByText('名称重复，请换一个')).toHaveAttribute('role', 'alert');
    await waitFor(() =>
      expect(screen.queryByTestId('dialog-host-auto-update')).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId('field-host-auto-update')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('dialog-host-form')).toBeInTheDocument();
  });
});

describe('编辑态资源告警 · 默认与保存', () => {
  it('创建态不渲染资源告警分区', () => {
    renderDialog();
    expect(screen.queryByTestId('host-form-alert')).not.toBeInTheDocument();
  });

  it('编辑态默认关闭：输入禁用并显示 90/90/90/2.0/5，开启后启用', async () => {
    const user = userEvent.setup();
    renderEdit();
    const section = screen.getByTestId('host-form-alert');
    expect(section).toHaveAttribute('data-state', 'off');
    expect(screen.getByTestId('field-host-alert-enabled')).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText('开启后可编辑；关闭时保留上次值。')).toBeInTheDocument();
    expect(screen.getByTestId('field-host-alert-cpu')).toBeDisabled();
    expect(screen.getByTestId('field-host-alert-cpu')).toHaveValue(90);
    expect(screen.getByTestId('field-host-alert-memory')).toHaveValue(90);
    expect(screen.getByTestId('field-host-alert-disk')).toHaveValue(90);
    expect(screen.getByTestId('field-host-alert-load')).toHaveValue(2);
    expect(screen.getByTestId('field-host-alert-duration')).toHaveValue(5);

    await user.click(screen.getByTestId('field-host-alert-enabled'));
    expect(section).toHaveAttribute('data-state', 'on');
    expect(screen.getByTestId('field-host-alert-cpu')).not.toBeDisabled();
    expect(screen.queryByText('开启后可编辑；关闭时保留上次值。')).not.toBeInTheDocument();
  });

  it('合法值保存：payload 含开关与五个数值，关闭时也保留上次值', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderEdit({ alertEnabled: true, alertCpuPct: 80 });
    await user.clear(screen.getByTestId('field-host-alert-memory'));
    await user.type(screen.getByTestId('field-host-alert-memory'), '70');
    await user.clear(screen.getByTestId('field-host-alert-load'));
    await user.type(screen.getByTestId('field-host-alert-load'), '3.5');
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      alertEnabled: true,
      alertCpuPct: 80,
      alertMemoryPct: 70,
      alertDiskPct: 90,
      alertLoadPerCore: 3.5,
      alertDurationMinutes: 5,
    });
  });

  it('关闭开关后仍提交已填值（关闭时保留上次值）', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderEdit({ alertEnabled: true, alertCpuPct: 75 });
    await user.click(screen.getByTestId('field-host-alert-enabled'));
    expect(screen.getByTestId('field-host-alert-cpu')).toBeDisabled();
    expect(screen.getByTestId('field-host-alert-cpu')).toHaveValue(75);
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ alertEnabled: false, alertCpuPct: 75 });
  });
});

describe('编辑态资源告警 · 一位小数回归', () => {
  it('一位小数负载 2.3 原样提交（AC-03 回归）', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderEdit({ alertEnabled: true, alertLoadPerCore: 2 });
    const load = screen.getByTestId('field-host-alert-load');
    await user.clear(load);
    await user.type(load, '2.3');
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ alertLoadPerCore: 2.3 });
  });
});

describe('编辑态资源告警 · 校验与失败', () => {
  it('非法值就近报错且不提交（0/101/两位小数/0 分钟）', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderEdit({ alertEnabled: true });
    fireEvent.change(screen.getByTestId('field-host-alert-cpu'), { target: { value: '0' } });
    fireEvent.change(screen.getByTestId('field-host-alert-memory'), { target: { value: '101' } });
    fireEvent.change(screen.getByTestId('field-host-alert-load'), { target: { value: '2.25' } });
    fireEvent.change(screen.getByTestId('field-host-alert-duration'), { target: { value: '0' } });
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    expect(screen.getByText('CPU 使用率需为 1–100 的整数')).toHaveAttribute('role', 'alert');
    expect(screen.getByText('内存使用率需为 1–100 的整数')).toBeInTheDocument();
    expect(screen.getByText('每核负载需为 0.1–100.0，最多 1 位小数')).toBeInTheDocument();
    expect(screen.getByText('连续满足时长需为 1–60 的整数分钟')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('空值不提交（不把空串当 0）', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderEdit({ alertEnabled: true });
    fireEvent.change(screen.getByTestId('field-host-alert-disk'), { target: { value: '' } });
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    expect(screen.getByText('磁盘使用率需为 1–100 的整数')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('保存失败保留对话框、提示 role=alert 且不丢已填值', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockRejectedValue(new Error('服务器内部错误'));
    renderEdit({ alertEnabled: true, alertCpuPct: 66 }, onSubmit);
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    expect(await screen.findByText('服务器内部错误')).toHaveAttribute('role', 'alert');
    expect(screen.getByTestId('dialog-host-form')).toBeInTheDocument();
    expect(screen.getByTestId('field-host-alert-cpu')).toHaveValue(66);
  });
});
