import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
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
