import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/utils';
import { ProfileVersionDialog } from './profile-version-dialog';

const apiMocks = vi.hoisted(() => ({
  aggregateVersions: vi.fn(),
  aggregateVersionDiff: vi.fn(),
  restoreAggregateVersion: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

type VersionItem = {
  id: number;
  versionNo: number;
  createdAt: string;
  actor: string;
  source: string;
  sourceLabel: string;
  contentBytes: number;
  contentHash: string;
  summary: Record<string, never>;
  restoredFromVersionNo: number | null;
  isCurrent: boolean;
};

function versionItem(overrides: Partial<VersionItem> = {}): VersionItem {
  return {
    id: 1,
    versionNo: 1,
    createdAt: '2026-12-01T00:00:00.000Z',
    actor: 'admin',
    source: 'manual',
    sourceLabel: '保存',
    contentBytes: 100,
    contentHash: 'hash-1',
    summary: {},
    restoredFromVersionNo: null,
    isCurrent: false,
    ...overrides,
  };
}

function listPayload(items: VersionItem[], count = 50) {
  return {
    data: items,
    pagination: {
      page: 1,
      pageSize: 20,
      total: items.length,
      totalPages: items.length ? 1 : 0,
      hasMore: false,
    },
    meta: {
      currentVersionId: items.find((item) => item.isCurrent)?.id ?? null,
      currentVersionNo: items.find((item) => item.isCurrent)?.versionNo ?? null,
      retention: { count, days: 180 },
      note: '版本只保存整包配置快照，不含访问密钥；恢复后会按当前成员重新生成。',
    },
  };
}

function renderDialog() {
  const onOpenChange = vi.fn();
  const onRestored = vi.fn();
  renderWithProviders(
    <ProfileVersionDialog
      open
      onOpenChange={onOpenChange}
      aggregateId={7}
      revision={3}
      onRestored={onRestored}
    />,
  );
  return { onOpenChange, onRestored };
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.aggregateVersions.mockResolvedValue(listPayload([versionItem()]));
  apiMocks.aggregateVersionDiff.mockResolvedValue({
    data: {
      identical: true,
      from: null,
      to: null,
      fromText: '',
      toText: '',
      summary: { changed: [] },
      redaction: true,
      note: '',
    },
  });
  apiMocks.restoreAggregateVersion.mockResolvedValue({ data: {} });
});

describe('整包版本历史弹窗', () => {
  it('头部显示两行保留与去重说明', async () => {
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    expect(await within(dialog).findByText('仅保留最近 50 个版本。')).not.toBeNull();
    expect(
      within(dialog).getByText('保存时内容未变化不新增版本；恢复旧版本会记录为新版本。'),
    ).not.toBeNull();
  });

  it('当前标记只跟随服务端 isCurrent，不按顺序或版本号推断', async () => {
    apiMocks.aggregateVersions.mockResolvedValue(
      listPayload(
        [
          versionItem({ id: 12, versionNo: 2, contentHash: 'hash-2', isCurrent: false }),
          versionItem({ id: 11, versionNo: 1, contentHash: 'hash-1', isCurrent: true }),
        ],
        20,
      ),
    );
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    expect(await within(dialog).findByText('仅保留最近 20 个版本。')).not.toBeNull();
    const v2Row = within(dialog).getByText('v2').parentElement;
    const v1Row = within(dialog).getByText('v1').parentElement;
    expect(v2Row).not.toBeNull();
    expect(v1Row).not.toBeNull();
    expect(within(v2Row!).queryByText('当前')).toBeNull();
    expect(within(v1Row!).getByText('当前')).not.toBeNull();
    expect(within(v1Row!).getByRole('button', { name: '恢复' })).toBeDisabled();
    expect(within(v2Row!).getByRole('button', { name: '恢复' })).not.toBeDisabled();
    expect(within(dialog).getAllByText('当前')).toHaveLength(1);
  });

  it('加载态保留头部说明并显示表格骨架', () => {
    apiMocks.aggregateVersions.mockReturnValue(new Promise(() => undefined));
    renderDialog();
    const dialog = screen.getByTestId('dialog-version-history');
    expect(within(dialog).getByText('仅保留最近 50 个版本。')).not.toBeNull();
    expect(
      within(dialog).getByText('保存时内容未变化不新增版本；恢复旧版本会记录为新版本。'),
    ).not.toBeNull();
    expect(within(dialog).getByRole('status', { name: '正在加载' })).not.toBeNull();
  });
});

describe('整包版本历史弹窗 · 空态与错误态', () => {
  it('空态保留空提示与头部说明', async () => {
    apiMocks.aggregateVersions.mockResolvedValue(listPayload([]));
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    expect(
      await within(dialog).findByText('还没有历史版本；首次保存或恢复后会记录。'),
    ).not.toBeNull();
    expect(
      within(dialog).getByText('保存时内容未变化不新增版本；恢复旧版本会记录为新版本。'),
    ).not.toBeNull();
  });

  it('错误态显示重试且不影响头部说明', async () => {
    apiMocks.aggregateVersions
      .mockRejectedValueOnce(new Error('版本加载失败'))
      .mockResolvedValue(listPayload([versionItem()]));
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    expect(await within(dialog).findByRole('alert')).not.toBeNull();
    expect(
      within(dialog).getByText('保存时内容未变化不新增版本；恢复旧版本会记录为新版本。'),
    ).not.toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(apiMocks.aggregateVersions).toHaveBeenCalledTimes(2));
    expect(await within(dialog).findByText('v1')).not.toBeNull();
  });
});
