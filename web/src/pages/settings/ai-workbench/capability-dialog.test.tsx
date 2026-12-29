/**
 * 能力编辑弹窗 R7 提示（Phase 3 批 3，02-ui §4.8.3 / AC-12-7 / A3）：
 * 只读列表工具 list_triggers / list_outputs 显示角色可见性提示句并由 fieldset
 * aria-describedby 引用；写 / 删除类不显示该提示；既有「至少选择一个角色」不变。
 */
import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';

vi.mock('@/lib/api/ai-workbench', () => ({
  aiWorkbenchApi: { capabilityOverride: vi.fn() },
  aiWorkbenchConfigApi: {},
}));

import { CapabilityEditDialog } from './capability-dialog';
import type { CapabilityRow } from './capability-row';

const HINT =
  '只读列表工具需角色工具策略包含该工具名才可达；未指定角色时对全部角色可见，建议启用时同时指定角色';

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

function renderDialog(capabilityRow: CapabilityRow): void {
  renderWithProviders(
    <CapabilityEditDialog
      row={capabilityRow}
      roles={[{ name: '通用助手' }]}
      onClose={vi.fn()}
      onSaved={vi.fn()}
    />,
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
        roles={[{ name: '通用助手' }]}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    await screen.findByTestId('capability-dialog');
    expect(screen.getByText('至少选择一个角色')).toBeInTheDocument();
    first.unmount();
    renderWithProviders(
      <CapabilityEditDialog
        row={row({ toolName: 'list_triggers', risk: 'read', roleVisibility: [] })}
        roles={[{ name: '通用助手' }]}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    await screen.findByTestId('capability-dialog');
    expect(screen.queryByText('至少选择一个角色')).toBeNull();
  });
});
