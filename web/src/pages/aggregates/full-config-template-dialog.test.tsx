import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createAggregateForm, type AggregateFormState } from './aggregate-model';
import { AggregateFullConfigFields } from './full-config-fields';
import type { FullConfigTemplateRow } from './full-config-model';

interface HarnessProps {
  initial?: FullConfigTemplateRow[];
  saving?: boolean;
  rowErrors?: Record<string, string>;
  onPatch?: (next: Partial<AggregateFormState>) => void;
}

function FieldsHarness({ initial = [], saving, rowErrors, onPatch }: HarnessProps) {
  const [form, setForm] = React.useState<AggregateFormState>(() => ({
    ...createAggregateForm(null, 'substore'),
    fullConfigTemplates: initial,
  }));
  return (
    <AggregateFullConfigFields
      form={form}
      existing={null}
      saving={saving}
      rowErrors={rowErrors}
      patch={(next) => {
        onPatch?.(next);
        setForm((current) => ({ ...current, ...next }));
      }}
    />
  );
}

function row(id: string, client: FullConfigTemplateRow['client'], url: string) {
  return { id, client, url };
}

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId('action-full-config-edit'));
  return await screen.findByRole('dialog', { name: '完整配置模板' });
}

function selectAll() {
  return screen.getAllByRole('combobox', { name: '客户端类型' }) as HTMLSelectElement[];
}

describe('完整配置模板弹窗 · 空态与打开', () => {
  it('空态文案、token 提示、添加按钮聚焦与取消/确定', async () => {
    const user = userEvent.setup();
    render(<FieldsHarness />);
    const dialog = await openDialog(user);
    expect(within(dialog).getByText('完整配置模板')).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        '按客户端类型配置通用 raw 模板 URL；未配置的客户端访问完整配置链接返回 404。',
      ),
    ).toBeInTheDocument();
    expect(dialog.textContent).toContain(
      '模板内引用带访问密钥的规则聚合地址时，请在 URL 中带 ?token=；轮换访问密钥后需同步更新模板。',
    );
    expect(within(dialog).getByTestId('full-config-rows')).toBeInTheDocument();
    expect(within(dialog).getByText('未配置完整配置模板')).toBeInTheDocument();
    expect(
      within(dialog).getByText('添加一行，选择客户端类型并填写模板地址。'),
    ).toBeInTheDocument();
    const add = within(dialog).getByTestId('action-full-config-add');
    await waitFor(() => expect(add).toHaveFocus());
    expect(add).toBeEnabled();
    expect(within(dialog).queryByText('六个客户端均已配置')).toBeNull();
    expect(within(dialog).getByRole('button', { name: '取消' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: '确定' })).toBeEnabled();
  });

  it('保存中禁用「编辑模板」按钮', () => {
    render(<FieldsHarness saving />);
    expect(screen.getByTestId('action-full-config-edit')).toBeDisabled();
  });
});

describe('完整配置模板弹窗 · 增删与客户端选项', () => {
  it('首行下拉聚焦、其它行占用的客户端禁用并标（已配置）', async () => {
    const user = userEvent.setup();
    render(<FieldsHarness initial={[row('r1', 'mihomo', '/raw/file-a'), row('r2', 'loon', '')]} />);
    const dialog = await openDialog(user);
    const selects = selectAll();
    await waitFor(() => expect(selects[0]).toHaveFocus());
    const firstOptions = Array.from(selects[0].options);
    expect(firstOptions.find((option) => option.value === 'loon')).toMatchObject({
      disabled: true,
      textContent: 'Loon（已配置）',
    });
    expect(firstOptions.find((option) => option.value === 'mihomo')?.disabled).toBe(false);
    const secondOptions = Array.from(selects[1].options);
    expect(secondOptions.find((option) => option.value === 'mihomo')).toMatchObject({
      disabled: true,
      textContent: 'Clash / mihomo（已配置）',
    });
    expect(secondOptions.find((option) => option.value === 'loon')?.disabled).toBe(false);
    expect(within(dialog).getByLabelText('Clash / mihomo 模板地址')).toHaveValue('/raw/file-a');
  });

  it('添加行取首个空闲客户端并聚焦 URL 输入；六行已满禁用并可删除恢复', async () => {
    const user = userEvent.setup();
    const five = ['mihomo', 'loon', 'surge', 'singbox', 'shadowrocket'] as const;
    render(<FieldsHarness initial={five.map((client) => row(`r-${client}`, client, ''))} />);
    const dialog = await openDialog(user);
    const add = within(dialog).getByTestId('action-full-config-add');
    expect(add).toBeEnabled();
    await user.click(add);
    expect(within(dialog).queryByText('六个客户端均已配置')).toBeInTheDocument();
    expect(add).toBeDisabled();
    const url = within(dialog).getByLabelText('Quantumult X 模板地址');
    await waitFor(() => expect(url).toHaveFocus());
    await user.click(within(dialog).getByTestId('action-full-config-row-delete-quantumultx'));
    expect(within(dialog).queryByTestId('action-full-config-row-delete-quantumultx')).toBeNull();
    expect(add).toBeEnabled();
    expect(within(dialog).queryByText('六个客户端均已配置')).toBeNull();
  });

  it('删除全部行后回到空态并聚焦添加按钮', async () => {
    const user = userEvent.setup();
    render(<FieldsHarness initial={[row('r1', 'mihomo', '/raw/file-a')]} />);
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByTestId('action-full-config-row-delete-mihomo'));
    expect(within(dialog).getByText('未配置完整配置模板')).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByTestId('action-full-config-add')).toHaveFocus());
  });
});

describe('完整配置模板弹窗 · 空 URL 写回与焦点', () => {
  it('空 URL 行忽略、trim 后写回并关闭弹窗、焦点回到编辑按钮', async () => {
    const user = userEvent.setup();
    const onPatch = vi.fn();
    render(
      <FieldsHarness
        initial={[row('r1', 'mihomo', '  /raw/file-a?token=synthetic  '), row('r2', 'loon', '  ')]}
        onPatch={onPatch}
      />,
    );
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole('button', { name: '确定' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '完整配置模板' })).toBeNull());
    expect(onPatch).toHaveBeenLastCalledWith({
      fullConfigTemplates: [{ id: 'r1', client: 'mihomo', url: '/raw/file-a?token=synthetic' }],
    });
    await waitFor(() => expect(screen.getByTestId('action-full-config-edit')).toHaveFocus());
  });
});

describe('完整配置模板弹窗 · 行内校验与汇总 Alert', () => {
  it('失焦行内校验、输入清除错误、确定失败汇总并聚焦首个错误行', async () => {
    const user = userEvent.setup();
    const onPatch = vi.fn();
    render(
      <FieldsHarness
        initial={[row('r1', 'mihomo', ''), row('r2', 'loon', 'ftp://bad')]}
        onPatch={onPatch}
      />,
    );
    const dialog = await openDialog(user);
    const loonInput = within(dialog).getByLabelText('Loon 模板地址');
    fireEvent.blur(loonInput);
    expect(within(dialog).getByTestId('full-config-row-error-loon').textContent).toBe(
      '仅支持 /raw/<slug> 或 http(s):// 地址',
    );
    expect(loonInput).toHaveAttribute('aria-invalid', 'true');
    expect(loonInput.getAttribute('aria-describedby')).toBeTruthy();
    await user.type(loonInput, '/x');
    expect(within(dialog).queryByTestId('full-config-row-error-loon')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: '确定' }));
    const summary = within(dialog)
      .getByText('请修正以下问题')
      .closest<HTMLElement>('[role="alert"]')!;
    expect(summary).not.toBeNull();
    expect(
      within(summary).getByText('Loon：仅支持 /raw/<slug> 或 http(s):// 地址'),
    ).toBeInTheDocument();
    expect(loonInput).toHaveFocus();
    expect(onPatch).not.toHaveBeenCalled();
    await user.clear(loonInput);
    await user.type(loonInput, 'https://example.com/loon');
    await user.click(within(dialog).getByRole('button', { name: '确定' }));
    await waitFor(() => expect(onPatch).toHaveBeenCalledTimes(1));
    expect(onPatch).toHaveBeenLastCalledWith({
      fullConfigTemplates: [{ id: 'r2', client: 'loon', url: 'https://example.com/loon' }],
    });
  });
});

describe('完整配置模板弹窗 · 取消与 Escape', () => {
  it('取消与 Escape 丢弃弹窗内编辑且不写回', async () => {
    const user = userEvent.setup();
    const onPatch = vi.fn();
    render(<FieldsHarness initial={[row('r1', 'mihomo', '/raw/file-a')]} onPatch={onPatch} />);
    let dialog = await openDialog(user);
    const input = within(dialog).getByLabelText('Clash / mihomo 模板地址');
    await user.clear(input);
    await user.type(input, '/raw/file-b');
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '完整配置模板' })).toBeNull());
    expect(onPatch).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('action-full-config-edit')).toHaveFocus());
    dialog = await openDialog(user);
    expect(within(dialog).getByLabelText('Clash / mihomo 模板地址')).toHaveValue('/raw/file-a');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '完整配置模板' })).toBeNull());
    expect(onPatch).not.toHaveBeenCalled();
    await openDialog(user);
    await user.click(screen.getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '完整配置模板' })).toBeNull());
    expect(onPatch).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('action-full-config-edit')).toHaveFocus());
  });
});

describe('完整配置模板弹窗 · 后端 422 与安全', () => {
  it('422 行错误预置到对应行并可被输入清除', async () => {
    const user = userEvent.setup();
    render(
      <FieldsHarness
        initial={[row('r1', 'mihomo', '/raw/file-a'), row('r2', 'loon', '/raw/file-b')]}
        rowErrors={{ mihomo: '模板地址无效' }}
      />,
    );
    const fieldsAlert = screen.getByRole('alert');
    expect(within(fieldsAlert).getByText('完整配置模板有误')).toBeInTheDocument();
    expect(within(fieldsAlert).getByText('Clash / mihomo：模板地址无效')).toBeInTheDocument();
    const dialog = await openDialog(user);
    expect(within(dialog).getByTestId('full-config-row-error-mihomo').textContent).toBe(
      '模板地址无效',
    );
    const mihomoInput = within(dialog).getByLabelText('Clash / mihomo 模板地址');
    expect(mihomoInput).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).queryByTestId('full-config-row-error-loon')).toBeNull();
    await user.type(mihomoInput, 'x');
    expect(within(dialog).queryByTestId('full-config-row-error-mihomo')).toBeNull();
  });

  it('XSS 文案按纯文本渲染且不出现 HTML 元素', async () => {
    const user = userEvent.setup();
    const payload = '<img src=x onerror="window.__xss=1">';
    render(
      <FieldsHarness
        initial={[row('r1', 'mihomo', '<script>window.__xss=1</script>')]}
        rowErrors={{ mihomo: payload }}
      />,
    );
    const dialog = await openDialog(user);
    expect(within(dialog).getByTestId('full-config-row-error-mihomo').textContent).toBe(payload);
    expect(dialog.querySelector('img')).toBeNull();
    expect(dialog.querySelector('script')).toBeNull();
    expect((window as unknown as Record<string, unknown>).__xss).toBeUndefined();
  });

  it('错误与 DOM 文本不泄漏 token，输入框无 title', async () => {
    const user = userEvent.setup();
    render(
      <FieldsHarness
        initial={[row('r1', 'mihomo', '/raw/file-a?token=secret-token&x=1')]}
        rowErrors={{}}
      />,
    );
    const dialog = await openDialog(user);
    const input = within(dialog).getByLabelText('Clash / mihomo 模板地址');
    expect(input).not.toHaveAttribute('title');
    await user.click(within(dialog).getByRole('button', { name: '确定' }));
    expect(within(dialog).getByTestId('full-config-row-error-mihomo').textContent).toBe(
      '/raw 地址只允许带 token 参数',
    );
    expect(dialog.textContent).not.toContain('secret-token');
    expect(document.body.textContent).not.toContain('secret-token');
  });
});
