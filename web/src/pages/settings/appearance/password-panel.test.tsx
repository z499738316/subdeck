import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { PasswordPanel } from './password-panel';

const apiMocks = vi.hoisted(() => ({ changePassword: vi.fn() }));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

type User = ReturnType<typeof userEvent.setup>;

async function fillPasswordChange(user: User, newPassword = 'newpass1') {
  await user.type(screen.getByTestId('field-pw-current'), 'oldpass');
  await user.type(screen.getByTestId('field-pw-new'), newPassword);
  await user.type(screen.getByTestId('field-pw-confirm'), newPassword);
}

async function openConfirm(user: User) {
  await fillPasswordChange(user);
  await user.click(screen.getByTestId('action-save-password'));
  return screen.findByRole('alertdialog', { name: '修改密码？' });
}

function saveForm(): HTMLFormElement {
  const form = screen.getByTestId('action-save-password').closest('form');
  if (!(form instanceof HTMLFormElement)) throw new Error('找不到改密表单');
  return form;
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.changePassword.mockResolvedValue({ ok: true });
});

describe('管理员改密面板 · 文案与占位', () => {
  it('两个密码框占位都是「至少 6 个字符」，不再有字段提示与勾选框', () => {
    renderWithProviders(<PasswordPanel currentUsername="admin" />);

    expect(screen.getByRole('heading', { name: '管理员账号与密码' })).toBeInTheDocument();
    expect(screen.queryByText('改密后所有会话失效')).toBeNull();
    expect(screen.getByTestId('field-pw-new')).toHaveAttribute('placeholder', '至少 6 个字符');
    expect(screen.getByTestId('field-pw-confirm')).toHaveAttribute('placeholder', '至少 6 个字符');
    expect(screen.queryByText('至少 6 个字符；修改密码后所有会话立即失效。')).toBeNull();
    expect(screen.queryByTestId('field-pw-revoke-ack')).toBeNull();
    expect(screen.queryByText(/我了解/)).toBeNull();
  });
});

describe('管理员改密面板 · 取消确认', () => {
  it('填新密码后保存先弹确认，取消不提交并保留输入与焦点', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PasswordPanel currentUsername="admin" />);
    const dialog = await openConfirm(user);

    expect(
      screen.getByText('修改密码后所有登录会话（含当前会话）将立即失效，需要重新登录。'),
    ).toBeInTheDocument();
    const cancel = screen.getByRole('button', { name: '取消' });
    await waitFor(() => expect(cancel).toHaveFocus());
    expect(apiMocks.changePassword).not.toHaveBeenCalled();

    await user.click(cancel);

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(apiMocks.changePassword).not.toHaveBeenCalled();
    expect(screen.getByTestId('field-pw-new')).toHaveValue('newpass1');
    expect(screen.getByTestId('field-pw-confirm')).toHaveValue('newpass1');
    expect(dialog).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('action-save-password')).toHaveFocus());
  });
});

describe('管理员改密面板 · 确认与其它提交路径', () => {
  it('确认后提交账号、当前密码与新密码，并沿用成功提示', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PasswordPanel currentUsername="admin" />);
    await openConfirm(user);

    await user.click(screen.getByRole('button', { name: '确认修改' }));

    await waitFor(() =>
      expect(apiMocks.changePassword).toHaveBeenCalledWith({
        username: 'admin',
        currentPassword: 'oldpass',
        newPassword: 'newpass1',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(toastMocks.success).toHaveBeenCalledWith('密码已更新，请重新登录');
  });

  it('Enter 提交（表单 submit 事件）同样先弹确认', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PasswordPanel currentUsername="admin" />);
    await fillPasswordChange(user);

    act(() => {
      fireEvent.submit(saveForm());
    });

    expect(await screen.findByRole('alertdialog', { name: '修改密码？' })).toBeInTheDocument();
    expect(apiMocks.changePassword).not.toHaveBeenCalled();
  });

  it('程序化 requestSubmit 与双击保存都必须先确认', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PasswordPanel currentUsername="admin" />);
    await fillPasswordChange(user);

    act(() => {
      saveForm().requestSubmit();
    });
    expect(await screen.findByRole('alertdialog', { name: '修改密码？' })).toBeInTheDocument();
    expect(apiMocks.changePassword).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await user.dblClick(screen.getByTestId('action-save-password'));
    expect(await screen.findByRole('alertdialog', { name: '修改密码？' })).toBeInTheDocument();
    expect(apiMocks.changePassword).not.toHaveBeenCalled();
  });
});

describe('管理员改密面板 · 不弹确认的提交', () => {
  it('只改账号不改密码：不弹确认，直接提交并提示账号已更新', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PasswordPanel currentUsername="admin" />);
    await user.clear(screen.getByTestId('field-pw-username'));
    await user.type(screen.getByTestId('field-pw-username'), 'newadmin');
    await user.type(screen.getByTestId('field-pw-current'), 'oldpass');

    await user.click(screen.getByTestId('action-save-password'));

    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() =>
      expect(apiMocks.changePassword).toHaveBeenCalledWith({
        username: 'newadmin',
        currentPassword: 'oldpass',
        newPassword: '',
      }),
    );
    expect(await screen.findByText('管理员账号已更新')).toBeInTheDocument();
  });

  it('账号和密码都没变：不弹确认，提示没有变化且不发请求', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PasswordPanel currentUsername="admin" />);
    await user.type(screen.getByTestId('field-pw-current'), 'oldpass');

    await user.click(screen.getByTestId('action-save-password'));

    expect(await screen.findByText('账号和密码都没有变化')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(apiMocks.changePassword).not.toHaveBeenCalled();
  });
});

describe('管理员改密面板 · 校验与失败', () => {
  it('不足 6 个字符：字段错误，确认框不出现', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PasswordPanel currentUsername="admin" />);
    await fillPasswordChange(user, '12345');

    await user.click(screen.getByTestId('action-save-password'));

    expect(await screen.findByText('新密码至少需要 6 个字符')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(apiMocks.changePassword).not.toHaveBeenCalled();
  });

  it('两次新密码不一致时显示内联错误且不弹确认', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PasswordPanel currentUsername="admin" />);
    await user.type(screen.getByTestId('field-pw-current'), 'oldpass');
    await user.type(screen.getByTestId('field-pw-new'), 'newpass1');
    await user.type(screen.getByTestId('field-pw-confirm'), 'newpass2');

    await user.click(screen.getByTestId('action-save-password'));

    expect(await screen.findByText('两次输入的新密码不一致')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(apiMocks.changePassword).not.toHaveBeenCalled();
  });

  it('提交失败：留在面板、错误可读、输入不丢，再次保存重新弹确认', async () => {
    const user = userEvent.setup();
    apiMocks.changePassword.mockRejectedValueOnce(new Error('服务暂时不可用'));
    renderWithProviders(<PasswordPanel currentUsername="admin" />);
    await openConfirm(user);

    await user.click(screen.getByRole('button', { name: '确认修改' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('服务暂时不可用');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByTestId('field-pw-new')).toHaveValue('newpass1');
    expect(screen.getByTestId('field-pw-current')).toHaveValue('oldpass');

    await user.click(screen.getByTestId('action-save-password'));
    expect(await screen.findByRole('alertdialog', { name: '修改密码？' })).toBeInTheDocument();
    expect(apiMocks.changePassword).toHaveBeenCalledTimes(1);
  });
});
