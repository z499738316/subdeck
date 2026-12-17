import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { ApiError } from '@/lib/errors';
import { renderWithProviders } from '@/test/utils';
import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import { ProfilePreviewSection } from './profile-preview-section';

const apiMocks = vi.hoisted(() => ({
  aggregateProfilePreview: vi.fn(),
  prepareAggregateLinks: vi.fn(),
}));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

const AGGREGATE = {
  id: 7,
  slug: 'profile-fixture',
  name: '整包夹具',
  kind: 'profile',
} as Aggregate;

function preview(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      kind: 'profile',
      content: 'proxies: []\n',
      contentType: 'text/yaml; charset=utf-8',
      stats: { subscriptions: 1 },
      warnings: ['link_not_prepared：部分订阅链接尚未创建，请先执行 prepare-links'],
      skipped: [],
      tokensMasked: true,
      linksPrepared: false,
      ...overrides,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.aggregateProfilePreview.mockResolvedValue(preview());
  apiMocks.prepareAggregateLinks.mockResolvedValue({ data: { created: 1, links: [] } });
});

describe('整包预览缺失订阅链接引导', () => {
  it('linksPrepared=false 显示告警与准备按钮，并过滤 link_not_prepared 警告', async () => {
    renderWithProviders(
      <ProfilePreviewSection aggregate={AGGREGATE} active onDownload={vi.fn()} />,
    );
    expect(await screen.findByText('订阅链接尚未全部创建')).toBeInTheDocument();
    expect(
      screen.getByText('公开访问不会自动创建缺失的订阅链接；先点「准备订阅链接」或保存整包配置。'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/part|^link_not_prepared/)).toBeNull();
    expect(screen.queryByText(/link_not_prepared/)).toBeNull();
    expect(screen.getByTestId('action-prepare-profile-links')).toBeInTheDocument();
    expect(screen.queryByText(/服务端自动补建/)).toBeNull();
  });

  it('准备成功 toast、失效重取预览，告警消失', async () => {
    apiMocks.aggregateProfilePreview
      .mockResolvedValueOnce(preview())
      .mockResolvedValueOnce(
        preview({ linksPrepared: true, warnings: [], content: 'proxies: [ok]\n' }),
      );
    renderWithProviders(
      <ProfilePreviewSection aggregate={AGGREGATE} active onDownload={vi.fn()} />,
    );
    await screen.findByTestId('action-prepare-profile-links');
    fireEvent.click(screen.getByTestId('action-prepare-profile-links'));
    await waitFor(() => expect(apiMocks.prepareAggregateLinks).toHaveBeenCalledWith(7));
    await waitFor(() =>
      expect(toastMocks.success).toHaveBeenCalledWith('订阅链接准备完成', '新建 1 个订阅链接'),
    );
    await waitFor(() => expect(screen.queryByText('订阅链接尚未全部创建')).not.toBeInTheDocument());
    expect(apiMocks.aggregateProfilePreview.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('准备失败在告警块内显示可重试原因', async () => {
    apiMocks.prepareAggregateLinks.mockRejectedValueOnce(new Error('接口不可用'));
    renderWithProviders(
      <ProfilePreviewSection aggregate={AGGREGATE} active onDownload={vi.fn()} />,
    );
    await screen.findByTestId('action-prepare-profile-links');
    fireEvent.click(screen.getByTestId('action-prepare-profile-links'));
    expect(await screen.findByText('接口不可用；可重试或保存整包配置。')).toBeInTheDocument();
    expect(screen.getByTestId('action-prepare-profile-links')).toBeEnabled();
  });
});

it('linksPrepared=true 不显示引导块，其它生成警告仍列出', async () => {
  apiMocks.aggregateProfilePreview.mockResolvedValue(
    preview({ linksPrepared: true, warnings: ['订阅停用，已跳过'] }),
  );
  renderWithProviders(<ProfilePreviewSection aggregate={AGGREGATE} active onDownload={vi.fn()} />);
  expect(await screen.findByText('生成警告')).toBeInTheDocument();
  expect(screen.getByText('订阅停用，已跳过')).toBeInTheDocument();
  expect(screen.queryByText('订阅链接尚未全部创建')).toBeNull();
});

describe('整包预览跳过项与错误映射（R3/R18/R23）', () => {
  it('结构化 skipped 格式化为订阅/规则集名称与归一化原因，标题为跳过项', async () => {
    apiMocks.aggregateProfilePreview.mockResolvedValue(
      preview({
        linksPrepared: true,
        warnings: [],
        skipped: [
          { type: 'subscription', name: '家庭订阅', reason: '已删除或不可用' },
          { type: 'rule', name: '基础规则', reason: '已到期' },
          '原样跳过项',
        ],
      }),
    );
    renderWithProviders(
      <ProfilePreviewSection aggregate={AGGREGATE} active onDownload={vi.fn()} />,
    );
    expect(await screen.findByText('跳过项')).toBeInTheDocument();
    expect(screen.getByText('订阅「家庭订阅」：不存在或不可用')).toBeInTheDocument();
    expect(screen.getByText('规则集「基础规则」：到期')).toBeInTheDocument();
    expect(screen.getByText('原样跳过项')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('[object Object]');
  });

  it('全停用与无可用成员错误映射为中文标题和预览原因', async () => {
    apiMocks.aggregateProfilePreview.mockRejectedValueOnce(
      new ApiError({
        message: 'All Subscriptions Disabled',
        status: 503,
        code: 'aggregate_members_all_disabled',
      }),
    );
    const allDisabled = renderWithProviders(
      <ProfilePreviewSection aggregate={AGGREGATE} active onDownload={vi.fn()} />,
    );
    expect(await screen.findByText('生成失败')).toBeInTheDocument();
    expect(
      screen.getByText('所有成员都停用，无法生成预览；启用任一订阅后重试。'),
    ).toBeInTheDocument();
    expect(allDisabled.queryByText('All Subscriptions Disabled')).toBeNull();
    allDisabled.unmount();

    apiMocks.aggregateProfilePreview.mockRejectedValueOnce(
      new ApiError({ message: '无可用成员', status: 409, code: 'profile_no_members' }),
    );
    renderWithProviders(
      <ProfilePreviewSection aggregate={AGGREGATE} active onDownload={vi.fn()} />,
    );
    expect(await screen.findByText('没有可用成员')).toBeInTheDocument();
    expect(screen.getByText('没有可用成员；请检查订阅与规则集后重试。')).toBeInTheDocument();
  });
});
