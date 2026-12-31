/**
 * 能力编辑弹窗（Phase 4 批 5，02-ui §3.5 / Phase 3 R7 提示）：
 * 1) 只读列表工具 list_triggers / list_outputs 显示 R7 提示（既有，改为启用角色）；
 * 2) 复选框只列 enabled 角色（按 name）；
 * 3) 残留名称可移除行（停用 / 不存在徽标、本地移除、保存才提交、焦点回退）。
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';

vi.mock('@/lib/api/ai-workbench', () => ({
  aiWorkbenchApi: { capabilityOverride: vi.fn() },
  aiWorkbenchConfigApi: {},
}));

import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import type { AiWorkbenchRoleItem } from '@/lib/contracts/generated';
import { CapabilityEditDialog } from './capability-dialog';
import type { CapabilityRow, RoleRow } from './capability-row';

const overrideMock = aiWorkbenchApi.capabilityOverride as ReturnType<typeof vi.fn>;

const HINT =
  '只读列表工具需角色工具策略包含该工具名才可达；未指定角色时对全部角色可见，建议启用时同时指定角色';

function role(overrides: Partial<AiWorkbenchRoleItem> = {}): RoleRow {
  return {
    id: 1,
    name: '通用助手',
    builtin: true,
    enabled: true,
    modelOverride: null,
    systemPrompt: '提示词',
    toolPolicy: [],
    budgetPolicy: {},
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function row(overrides: Partial<CapabilityRow> = {}): CapabilityRow {
  return {
    toolName: 'list_triggers',
    description: '只读列表工具描述文字',
    risk: 'read',
    elevated: false,
    enabled: true,
    stale: false,
    roleVisibility: ['通用助手'],
    descriptionOverride: null,
    ...overrides,
  };
}

function renderDialog(capabilityRow: CapabilityRow, roles: RoleRow[] = [role()]): void {
  renderWithProviders(
    <CapabilityEditDialog row={capabilityRow} roles={roles} onClose={vi.fn()} onSaved={vi.fn()} />,
  );
}

describe('能力面板只读列表工具 R7 提示', () => {
  it.each(['list_triggers', 'list_outputs'] as const)(
    '%s（read）显示逐字提示句，fieldset aria-describedby 指向该提示',
    async (toolName) => {
      renderDialog(row({ toolName, risk: 'read' }));
      await screen.findByTestId('capability-dialog');
      const hint = screen.getByText(HINT);
      expect(hint).toBeInTheDocument();
      const fieldset = document.querySelector('fieldset');
      expect(fieldset).not.toBeNull();
      const describedBy = fieldset?.getAttribute('aria-describedby');
      expect(describedBy).toBeTruthy();
      const target = describedBy ? document.getElementById(describedBy) : null;
      expect(target).toBe(hint);
      expect(target?.textContent).toBe(HINT);
    },
  );

  it.each([
    ['write', 'toggle_aggregate'],
    ['delete', 'delete_output'],
  ] as const)('%s（%s）不显示 R7 提示', async (risk, toolName) => {
    renderDialog(row({ toolName, risk }));
    await screen.findByTestId('capability-dialog');
    expect(screen.queryByText(HINT)).toBeNull();
    const fieldset = document.querySelector('fieldset');
    expect(fieldset).not.toBeNull();
    expect(fieldset?.getAttribute('aria-describedby')).toBeNull();
  });

  it('既有「至少选择一个角色」提示不变：写类未选角色显示，只读列表不显示', async () => {
    const first = renderWithProviders(
      <CapabilityEditDialog
        row={row({ toolName: 'toggle_aggregate', risk: 'write', roleVisibility: [] })}
        roles={[role()]}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    await screen.findByTestId('capability-dialog');
    expect(screen.getByText('至少选择一个角色')).toBeInTheDocument();
    first.unmount();
    renderDialog(row({ toolName: 'list_triggers', risk: 'read', roleVisibility: [] }));
    await screen.findByTestId('capability-dialog');
    expect(screen.queryByText('至少选择一个角色')).toBeNull();
  });
});

describe('能力弹窗按启用角色过滤与残留名称移除', () => {
  it('复选框只列 enabled===true 角色，并按 name 排序', async () => {
    const roles = [
      role({ id: 1, name: '通用助手', enabled: true }),
      role({ id: 2, name: '值班诊断员', enabled: false }),
      role({ id: 3, name: '安全审计员', enabled: true }),
    ];
    renderDialog(row({ roleVisibility: [] }), roles);
    await screen.findByTestId('capability-dialog');
    const group = screen.getByRole('group', { name: '可用角色' });
    expect(within(group).getByRole('checkbox', { name: '安全审计员' })).toBeInTheDocument();
    expect(within(group).getByRole('checkbox', { name: '通用助手' })).toBeInTheDocument();
    const names = within(group)
      .getAllByRole('checkbox')
      .map((box) => box.getAttribute('aria-label') ?? box.parentElement?.textContent ?? '');
    expect(names).toEqual(['安全审计员', '通用助手']);
    expect(within(group).queryByText('值班诊断员')).toBeNull();
  });

  it('残留行显示停用 / 不存在徽标；移除仅改本地 selected，保存才提交且焦点回退', async () => {
    overrideMock.mockResolvedValue({ data: { toolName: 'list_triggers', enabled: true } });
    const roles = [
      role({ id: 1, name: '通用助手', enabled: true }),
      role({ id: 2, name: '旧角色', enabled: false }),
    ];
    renderDialog(row({ roleVisibility: ['通用助手', '旧角色', '幽灵'] }), roles);
    await screen.findByTestId('capability-dialog');
    const residue = screen.getByTestId('capability-visibility-residue');
    expect(residue).toHaveTextContent('以下名称不在启用角色中，可移除');
    expect(within(residue).getByText('旧角色')).toBeInTheDocument();
    expect(within(residue).getByText('停用')).toBeInTheDocument();
    expect(within(residue).getByText('幽灵')).toBeInTheDocument();
    expect(within(residue).getByText('不存在')).toBeInTheDocument();
    expect(within(residue).queryByText('通用助手')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '移除 旧角色' }));
    expect(screen.queryByRole('button', { name: '移除 旧角色' })).toBeNull();
    expect(overrideMock).not.toHaveBeenCalled();
    const nextRemove = screen.getByRole('button', { name: '移除 幽灵' });
    await waitFor(() => expect(nextRemove).toHaveFocus());
    fireEvent.click(nextRemove);
    const enabledBox = document.getElementById('capability-enabled');
    expect(enabledBox).not.toBeNull();
    await waitFor(() => expect(enabledBox).toHaveFocus());
    fireEvent.click(screen.getByTestId('capability-dialog-save'));
    await waitFor(() => expect(overrideMock).toHaveBeenCalledTimes(1));
    expect(overrideMock.mock.calls[0][1]).toMatchObject({ roleVisibility: ['通用助手'] });
  });

  it('无残留名称时不渲染残留行', async () => {
    renderDialog(row({ roleVisibility: ['通用助手'] }), [role()]);
    await screen.findByTestId('capability-dialog');
    expect(screen.queryByTestId('capability-visibility-residue')).toBeNull();
  });
});
