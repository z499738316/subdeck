/**
 * 设置页「AI 工作台」分区返工单测（批次 4 返工）：
 * M-1 模型配置键名对齐（aiBaseUrl/aiModel/掩码回填/改地址强制）；
 * M-2 角色名单走 aiWorkbenchRoleList（typed API）；
 * M-3 恢复默认走缩短二次确认 + 读取失败不视为已加载；
 * M-6 重新确认经警告框；取舍 9 启用高危/删除类能力经二次确认。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';

vi.mock('@/lib/api/ai-workbench', () => ({
  aiWorkbenchApi: { capabilities: vi.fn(), capabilityOverride: vi.fn(), feedbackList: vi.fn() },
  aiWorkbenchConfigApi: {
    get: vi.fn(),
    update: vi.fn(),
    test: vi.fn(),
    roles: vi.fn(),
    roleCreate: vi.fn(),
    roleUpdate: vi.fn(),
    roleDelete: vi.fn(),
    externalToolsList: vi.fn(),
    externalToolsGrantsUpdate: vi.fn(),
  },
}));
vi.mock('@/lib/api/settings', () => ({
  settingsApi: { settings: vi.fn(), saveSettings: vi.fn() },
}));

import { aiWorkbenchApi, aiWorkbenchConfigApi } from '@/lib/api/ai-workbench';
import { settingsApi } from '@/lib/api/settings';
import { ModelConfigPanel } from './model-config-panel';
import { CapabilityPanel } from './capability-panel';
import { RetentionPanel } from './retention-panel';
import { AiWorkbenchSection } from './ai-workbench-section';

const configApi = aiWorkbenchConfigApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
const wbApi = aiWorkbenchApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
const settings = settingsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('M-1 模型配置键名对齐契约', () => {
  const savedConfig = {
    data: {
      aiBaseUrl: 'https://api.example.com/v1',
      aiModel: 'gpt-test',
      aiApiKeySet: true,
      aiApiKeyMask: 'sk-****',
    },
  };

  it('读取回填 aiBaseUrl/aiModel 并显示掩码（不回显明文）', async () => {
    configApi.get.mockResolvedValue(savedConfig);
    renderWithProviders(<ModelConfigPanel />);
    await waitFor(() =>
      expect((screen.getByTestId('config-base-url') as HTMLInputElement).value).toBe(
        savedConfig.data.aiBaseUrl,
      ),
    );
    expect((screen.getByTestId('config-model') as HTMLInputElement).value).toBe('gpt-test');
    expect(screen.getByTestId('config-key-masked').textContent).toContain('sk-****');
  });

  it('保存请求体键名恰为 aiBaseUrl/aiModel（无未知键）', async () => {
    configApi.get.mockResolvedValue(savedConfig);
    configApi.update.mockResolvedValue({ data: savedConfig.data });
    renderWithProviders(<ModelConfigPanel />);
    await waitFor(() =>
      expect((screen.getByTestId('config-model') as HTMLInputElement).value).toBe('gpt-test'),
    );
    fireEvent.change(screen.getByTestId('config-model'), { target: { value: 'gpt-next' } });
    fireEvent.click(screen.getByTestId('config-save'));
    await waitFor(() => expect(configApi.update).toHaveBeenCalledTimes(1));
    const body = configApi.update.mock.calls[0][0] as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['aiBaseUrl', 'aiModel']);
    expect(body.aiModel).toBe('gpt-next');
  });

  it('改地址不重填密钥：前端拦截零请求并显示固定文案', async () => {
    configApi.get.mockResolvedValue(savedConfig);
    renderWithProviders(<ModelConfigPanel />);
    await waitFor(() =>
      expect((screen.getByTestId('config-base-url') as HTMLInputElement).value).toBe(
        savedConfig.data.aiBaseUrl,
      ),
    );
    fireEvent.change(screen.getByTestId('config-base-url'), {
      target: { value: 'https://other.example.com/v1' },
    });
    fireEvent.click(screen.getByTestId('config-save'));
    await waitFor(() =>
      expect(screen.getByTestId('config-key-error').textContent).toContain(
        '更换接口地址后需要重新填写 API Key',
      ),
    );
    expect(configApi.update).not.toHaveBeenCalled();
  });
});

describe('M-2 角色名单走契约操作 id', () => {
  it('CapabilityPanel 调 aiWorkbenchConfigApi.roles（aiWorkbenchRoleList）', async () => {
    wbApi.capabilities.mockResolvedValue({
      data: [
        {
          toolName: 'toggle_aggregate',
          operationId: 'aggregateSetEnabled',
          method: 'PUT',
          path: '/a',
          description: '写能力描述文字',
          risk: 'write',
          elevated: true,
          enabled: false,
          stale: false,
          roleVisibility: ['通用助手'],
          descriptionOverride: null,
          source: 'route',
          updatedAt: 0,
        },
      ],
    });
    configApi.roles.mockResolvedValue({ data: { roles: [{ name: '通用助手' }] } });
    renderWithProviders(<CapabilityPanel />);
    await waitFor(() => expect(configApi.roles).toHaveBeenCalled());
    expect(wbApi.capabilities).toHaveBeenCalled();
  });
});

function renderRetention(days: number): void {
  settings.settings.mockResolvedValue({ data: { settings: { aiWorkbenchRetentionDays: days } } });
  settings.saveSettings.mockResolvedValue({});
  renderWithProviders(<RetentionPanel />);
}

interface CapabilityMockRow {
  risk: 'read' | 'write' | 'delete';
  elevated: boolean;
  enabled: boolean;
  stale: boolean;
  roleVisibility: string[];
}

function mockCapabilityRow(overrides: Partial<CapabilityMockRow>): void {
  const row = {
    toolName: 'toggle_aggregate',
    operationId: 'aggregateSetEnabled',
    method: 'PUT',
    path: '/a',
    description: '能力描述文字（不少于二十个字符以上的长度）',
    risk: 'write' as const,
    elevated: true,
    enabled: false,
    stale: false,
    roleVisibility: ['通用助手'],
    descriptionOverride: null,
    source: 'route',
    updatedAt: 0,
    ...overrides,
  };
  wbApi.capabilities.mockResolvedValue({ data: [row] });
  configApi.roles.mockResolvedValue({ data: { roles: [{ name: '通用助手' }] } });
  wbApi.capabilityOverride.mockResolvedValue({ data: { toolName: row.toolName, enabled: true } });
}

async function renderCapabilityPanel(waitTestId: string, filter?: 'read'): Promise<void> {
  renderWithProviders(<CapabilityPanel />);
  if (filter === 'read') {
    await waitFor(() => expect(screen.getByTestId('caps-filter-read')).toBeTruthy());
    fireEvent.click(screen.getByTestId('caps-filter-read'));
  }
  await waitFor(() => expect(screen.getByTestId(waitTestId)).toBeTruthy());
}

describe('M-3 / M-6 / 取舍 9 确认弹窗', () => {
  it('M-3：当前 365 点「恢复默认」先弹「缩短保留期？」，确认前零保存请求', async () => {
    renderRetention(365);
    await waitFor(() => expect(screen.getByTestId('retention-days')).toBeTruthy());
    fireEvent.click(screen.getByText('恢复默认'));
    await waitFor(() => expect(screen.getByTestId('retention-confirm-dialog')).toBeTruthy());
    expect(settings.saveSettings).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('保存并清理'));
    await waitFor(() => expect(settings.saveSettings).toHaveBeenCalledTimes(1));
    expect(settings.saveSettings.mock.calls[0][0]).toEqual({ aiWorkbenchRetentionDays: 90 });
  });

  it('M-3：读取失败显示错误行且不把默认值当已加载基线', async () => {
    settings.settings.mockRejectedValue(new Error('boom'));
    renderWithProviders(<RetentionPanel />);
    await waitFor(() => expect(screen.getByTestId('retention-load-failed')).toBeTruthy());
    expect(screen.queryByTestId('retention-days')).toBeNull();
  });

  it('M-6：重新确认先弹警告框，确认前零提交', async () => {
    mockCapabilityRow({ stale: true });
    await renderCapabilityPanel('capability-reconfirm');
    fireEvent.click(screen.getByTestId('capability-reconfirm'));
    await waitFor(() => expect(screen.getByTestId('capability-confirm-dialog')).toBeTruthy());
    expect(wbApi.capabilityOverride).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('capability-confirm-accept'));
    await waitFor(() => expect(wbApi.capabilityOverride).toHaveBeenCalledTimes(1));
    expect(wbApi.capabilityOverride.mock.calls[0][0]).toBe('toggle_aggregate');
    expect(wbApi.capabilityOverride.mock.calls[0][1].enabled).toBe(true);
  });

  it('取舍 9：启用标高危能力经二次确认，确认后才提交', async () => {
    mockCapabilityRow({});
    await renderCapabilityPanel('capability-toggle');
    fireEvent.click(screen.getByTestId('capability-toggle'));
    await waitFor(() => expect(screen.getByTestId('capability-confirm-dialog')).toBeTruthy());
    expect(wbApi.capabilityOverride).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('capability-confirm-accept'));
    await waitFor(() => expect(wbApi.capabilityOverride).toHaveBeenCalledTimes(1));
  });

  it('取舍 9：只读能力启停直接提交不弹窗', async () => {
    mockCapabilityRow({ risk: 'read', elevated: false, enabled: true, roleVisibility: [] });
    await renderCapabilityPanel('capability-toggle', 'read');
    fireEvent.click(screen.getByTestId('capability-toggle'));
    await waitFor(() => expect(wbApi.capabilityOverride).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('capability-confirm-dialog')).toBeNull();
  });
});

// 批次 5 M-2：网关推理全局覆盖表单补回（止血开关无 env 回落，界面唯一入口）。
import { ReasoningOverridePanel } from './reasoning-override-panel';

const reasoningSettings = (overrides: Record<string, unknown> = {}) => ({
  data: {
    settings: {
      aiThinkingOverride: 'none',
      aiThinkingMode: '',
      aiThinkingMinMaxTokens: '',
      ...overrides,
    },
  },
});

describe('M-2 网关推理全局覆盖表单', () => {
  it('读取回填三字段（override/mode/threshold）', async () => {
    settings.settings.mockResolvedValue(
      reasoningSettings({
        aiThinkingOverride: 'always',
        aiThinkingMode: 'off',
        aiThinkingMinMaxTokens: '2048',
      }),
    );
    renderWithProviders(<ReasoningOverridePanel />);
    await waitFor(() =>
      expect((screen.getByTestId('reasoning-override') as HTMLSelectElement).value).toBe('always'),
    );
    expect((screen.getByTestId('reasoning-mode') as HTMLSelectElement).value).toBe('off');
    expect((screen.getByTestId('reasoning-min-max') as HTMLInputElement).value).toBe('2048');
  });

  it('保存请求体恰含三个推理字段（settings 专用路径）并显示成功', async () => {
    settings.settings.mockResolvedValue(reasoningSettings());
    settings.saveSettings.mockResolvedValue({});
    renderWithProviders(<ReasoningOverridePanel />);
    await waitFor(() => expect(screen.getByTestId('reasoning-save')).toBeTruthy());
    const minMax = screen.getByTestId('reasoning-min-max') as HTMLInputElement;
    fireEvent.change(minMax, { target: { value: '1024' } });
    await waitFor(() => expect(minMax.value).toBe('1024'));
    const override = screen.getByTestId('reasoning-override') as HTMLSelectElement;
    fireEvent.change(override, { target: { value: 'always' } });
    await waitFor(() => expect(override.value).toBe('always'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('reasoning-save'));
      await Promise.resolve();
    });
    await waitFor(() => expect(settings.saveSettings).toHaveBeenCalledTimes(1));
    expect(settings.saveSettings.mock.calls[0][0]).toEqual({
      aiThinkingOverride: 'always',
      aiThinkingMode: '',
      aiThinkingMinMaxTokens: '1024',
    });
    await waitFor(() =>
      expect(screen.getByTestId('reasoning-result').textContent).toContain('已保存'),
    );
  });

  it('非法阈值（负数/非数字）客户端拦截，零保存请求', async () => {
    settings.settings.mockResolvedValue(reasoningSettings());
    renderWithProviders(<ReasoningOverridePanel />);
    await waitFor(() => expect(screen.getByTestId('reasoning-save')).toBeTruthy());
    fireEvent.change(screen.getByTestId('reasoning-min-max'), { target: { value: '-5' } });
    fireEvent.click(screen.getByTestId('reasoning-save'));
    await waitFor(() => expect(screen.getByTestId('reasoning-error')).toBeTruthy());
    expect(settings.saveSettings).not.toHaveBeenCalled();
  });

  it('读取失败显示错误行 + 重试，不把默认值当已加载基线', async () => {
    settings.settings.mockRejectedValue(new Error('boom'));
    renderWithProviders(<ReasoningOverridePanel />);
    await waitFor(() => expect(screen.getByTestId('reasoning-load-failed')).toBeTruthy());
    expect(screen.queryByTestId('reasoning-override')).toBeNull();
  });
});

describe('设置页 AI 工作台分区面板与深链（Phase 4 批 5）', () => {
  it('PANELS 含 reasoning / roles：末位渲染角色管理，深链 panel=roles 滚动并聚焦 h3', async () => {
    configApi.get.mockResolvedValue({
      data: { aiBaseUrl: '', aiModel: '', aiApiKeySet: false, aiApiKeyMask: '' },
    });
    configApi.roles.mockResolvedValue({ data: { roles: [] } });
    wbApi.capabilities.mockResolvedValue({ data: [] });
    wbApi.feedbackList.mockResolvedValue({
      data: [],
      nextCursor: null,
      summary: { totals: { up: 0, down: 0 }, byRole: [], byModel: [] },
    });
    settings.settings.mockResolvedValue({ data: { settings: {} } });
    renderWithProviders(<AiWorkbenchSection />, { route: '/?panel=roles' });
    await waitFor(() => expect(screen.getByTestId('roles-panel')).toBeTruthy());
    const panels = [
      'model',
      'capabilities',
      'automation',
      'retention',
      'reasoning',
      'roles',
      'external-mcp',
    ].map((panel) => document.querySelector(`[data-panel="${panel}"]`));
    expect(panels.every(Boolean)).toBe(true);
    const heading = screen.getByRole('heading', { name: '角色管理', level: 3 });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('PANELS 末位新增 external-mcp：深链 panel=external-mcp 聚焦「外部 MCP 工具」h3 并清参', async () => {
    configApi.get.mockResolvedValue({
      data: { aiBaseUrl: '', aiModel: '', aiApiKeySet: false, aiApiKeyMask: '' },
    });
    configApi.roles.mockResolvedValue({ data: { roles: [] } });
    wbApi.capabilities.mockResolvedValue({ data: [] });
    wbApi.feedbackList.mockResolvedValue({
      data: [],
      nextCursor: null,
      summary: { totals: { up: 0, down: 0 }, byRole: [], byModel: [] },
    });
    settings.settings.mockResolvedValue({ data: { settings: {} } });
    renderWithProviders(<AiWorkbenchSection />, { route: '/?panel=external-mcp' });
    await waitFor(() => expect(screen.getByTestId('external-mcp-panel')).toBeTruthy());
    const ordering = Array.from(document.querySelectorAll('[data-panel]')).map((node) =>
      node.getAttribute('data-panel'),
    );
    expect(ordering.indexOf('external-mcp')).toBeGreaterThan(ordering.indexOf('roles'));
    const heading = await screen.findByRole('heading', { name: '外部 MCP 工具', level: 3 });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });
});
