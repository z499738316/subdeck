import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@/lib/errors';
import { renderWithProviders } from '@/test/utils';
import { makeSettings, makeSettingsResponse } from '../settings-fixtures';
import { PublicBasePanel } from './public-base-panel';
import { RetentionPanel } from './retention-panel';
import { ValidationPanel } from './validation-panel';

const apiMocks = vi.hoisted(() => ({
  saveSettings: vi.fn(),
  validateResources: vi.fn(),
}));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

describe('对外地址面板', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.saveSettings.mockResolvedValue(
      makeSettingsResponse({ publicBaseUrl: 'https://new.example.com' }),
    );
  });

  it('拒绝非法地址且不请求接口', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PublicBasePanel data={makeSettingsResponse()} />);
    const input = screen.getByTestId('field-public-base-url');
    await user.clear(input);
    await user.type(input, 'ftp://bad.example.com');
    await user.click(screen.getByTestId('action-save-public-base'));

    expect(await screen.findByText(/请填写完整的 http\(s\) 地址/)).toBeInTheDocument();
    expect(apiMocks.saveSettings).not.toHaveBeenCalled();
  });

  it('修改地址需二次确认并保存，页面底部使用同一响应', async () => {
    const user = userEvent.setup();
    const { queryClient } = renderWithProviders(<PublicBasePanel data={makeSettingsResponse()} />);
    const input = screen.getByTestId('field-public-base-url');
    await user.clear(input);
    await user.type(input, 'https://new.example.com');
    await user.click(screen.getByTestId('action-save-public-base'));

    expect(await screen.findByText('修改对外地址？')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '确认修改' }));
    await waitFor(() =>
      expect(apiMocks.saveSettings).toHaveBeenCalledWith({
        publicBaseUrl: 'https://new.example.com',
      }),
    );
    expect(await screen.findByTestId('public-base-note')).toHaveTextContent(
      '已保存，新的公开链接将使用该地址',
    );
    expect(queryClient.getQueryData(['settings'])).toBeTruthy();
  });
});

describe('对外地址面板·错误映射', () => {
  it('后端 invalid_public_base_url 映射为字段错误', async () => {
    const user = userEvent.setup();
    apiMocks.saveSettings.mockRejectedValueOnce(
      new ApiError({
        message: 'invalid public base url',
        status: 400,
        code: 'invalid_public_base_url',
      }),
    );
    renderWithProviders(<PublicBasePanel data={makeSettingsResponse()} />);
    const input = screen.getByTestId('field-public-base-url');
    await user.clear(input);
    await user.type(input, 'https://new.example.com');
    await user.click(screen.getByTestId('action-save-public-base'));
    await user.click(await screen.findByRole('button', { name: '确认修改' }));

    expect(await screen.findByTestId('public-base-note')).toHaveTextContent(
      '请填写完整的 http(s) 地址',
    );
  });
});

it('订阅示例使用无后缀 /sub/example，不再显示 .yaml', () => {
  renderWithProviders(<PublicBasePanel data={makeSettingsResponse()} />);
  expect(screen.getByText('订阅示例：https://subdeck.example.com/sub/example')).toBeInTheDocument();
  expect(screen.queryByText(/\.yaml/)).toBeNull();
});

describe('版本保留策略', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('降低保留值需危险确认后才保存', async () => {
    const user = userEvent.setup();
    apiMocks.saveSettings.mockResolvedValue(
      makeSettingsResponse({ versionRetentionCount: 20, versionRetentionDays: 100 }),
    );
    renderWithProviders(<RetentionPanel settings={makeSettings()} />);
    await user.clear(screen.getByTestId('field-retention-count'));
    await user.type(screen.getByTestId('field-retention-count'), '20');
    await user.clear(screen.getByTestId('field-retention-days'));
    await user.type(screen.getByTestId('field-retention-days'), '100');
    await user.click(screen.getByTestId('action-save-retention'));

    expect(await screen.findByText('保存保留策略')).toBeInTheDocument();
    expect(apiMocks.saveSettings).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '保存并清理' }));
    await waitFor(() =>
      expect(apiMocks.saveSettings).toHaveBeenCalledWith({
        versionRetentionCount: 20,
        versionRetentionDays: 100,
      }),
    );
  });
});

describe('资源校验面板', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('资源校验展示进行中、通过/问题与错误状态', async () => {
    const user = userEvent.setup();
    let resolveValidation: (value: unknown) => void = () => {};
    apiMocks.validateResources.mockImplementationOnce(
      () => new Promise((resolve) => (resolveValidation = resolve)),
    );
    renderWithProviders(<ValidationPanel />);
    await user.click(screen.getByTestId('action-run-validation'));
    expect(await screen.findByText('正在校验全部资源…')).toBeInTheDocument();

    resolveValidation({
      data: [
        {
          id: 1,
          name: '测试资源',
          slug: 'test',
          kind: 'rule',
          errors: 1,
          warnings: 0,
          issues: [{ level: 'error', message: '格式不合法' }],
        },
      ],
      pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
      meta: { summary: { resources: 1, clean: 0, withIssues: 1, errors: 1, warnings: 0 } },
    });
    expect(await screen.findByText('测试资源')).toBeInTheDocument();
    expect(screen.getByText('格式不合法')).toBeInTheDocument();
    expect(screen.getByTestId('validation-summary')).toHaveTextContent('1');

    apiMocks.validateResources.mockRejectedValueOnce(new Error('接口不可用'));
    await user.click(screen.getByTestId('action-run-validation'));
    expect(await screen.findByText(/校验失败：接口不可用/)).toBeInTheDocument();
  });
});
