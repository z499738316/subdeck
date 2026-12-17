import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  Aggregate,
  AggregateContentCacheEntry,
  RuleFormat,
} from '@/pages/aggregates/aggregate-types';
import { renderWithProviders } from '@/test/utils';
import { AggregateContentCacheSection } from './aggregate-content-cache';

const apiMocks = vi.hoisted(() => ({
  aggregate: vi.fn(),
  clearAggregateContentCache: vi.fn(),
}));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

const FORMATS: RuleFormat[] = [
  {
    id: 'mihomo',
    label: 'Clash.Meta (mihomo)',
    ext: 'yaml',
    contentType: 'text/yaml; charset=utf-8',
    aggregate: false,
    description: 'Clash.Meta / mihomo 配置',
  },
  {
    id: 'shadowrocket',
    label: 'Shadowrocket',
    ext: 'txt',
    contentType: 'text/plain; charset=utf-8',
    aggregate: false,
    description: 'Base64 URI 列表',
  },
];

function aggregate(): Aggregate {
  return {
    id: 12,
    slug: 'demo',
    name: '演示聚合',
    kind: 'substore',
    collection: '',
    config: {},
    ruleIds: [],
    rulePolicies: {},
    options: {},
    enabled: true,
    hidden: false,
    revision: 1,
    cachedAt: '2026-12-01T00:00:00Z',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    subscriptions: ['节点'],
    publicPath: '/sub/demo',
    stats: {},
  };
}

function entry(overrides: Partial<AggregateContentCacheEntry> = {}): AggregateContentCacheEntry {
  return {
    formatId: 'mihomo',
    bytes: 2048,
    cachedAt: new Date(Date.now() - 60_000).toISOString(),
    lastFailedAt: null,
    lastError: '',
    ...overrides,
  };
}

function renderSection(entries: AggregateContentCacheEntry[] | undefined, formats = FORMATS) {
  apiMocks.aggregate.mockResolvedValue({
    data: { ...aggregate(), contentCache: entries },
  });
  return renderWithProviders(
    <AggregateContentCacheSection aggregate={aggregate()} formats={formats} />,
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  apiMocks.aggregate.mockReset();
  apiMocks.clearAggregateContentCache.mockReset();
  toastMocks.success.mockReset();
  toastMocks.error.mockReset();
  toastMocks.info.mockReset();
});

describe('内容快照区：数据与三态', () => {
  it('按格式展示大小/缓存时间/上次失败/错误摘要，长错误可展开收起', async () => {
    const user = userEvent.setup();
    const longError = `订阅引擎返回异常：${'x'.repeat(120)}`;
    renderSection([
      entry({
        formatId: 'mihomo',
        bytes: 2048,
        lastFailedAt: new Date().toISOString(),
        lastError: longError,
      }),
      entry({ formatId: 'shadowrocket', bytes: 40, lastError: '' }),
    ]);
    expect(await screen.findByText('Clash.Meta (mihomo)')).toBeInTheDocument();
    expect(screen.getByText('Shadowrocket')).toBeInTheDocument();
    expect(screen.getByText('2.0 KB')).toBeInTheDocument();
    expect(screen.getByText('40 B')).toBeInTheDocument();
    expect(screen.getAllByText(/缓存于/)).toHaveLength(2);
    expect(screen.getByText(/上次失败/)).toBeInTheDocument();
    const errorText = screen.getByText(/上次错误：/);
    expect(errorText.className).toContain('line-clamp-2');
    const expand = screen.getByRole('button', { name: '展开' });
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    await user.click(expand);
    expect(screen.getByRole('button', { name: '收起' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/上次错误：/).className).not.toContain('line-clamp-2');
    const text = document.body.textContent || '';
    expect(text).not.toContain('content');
    expect(text).not.toContain('signature');
  });

  it('短错误不显示展开按钮；无失败不显示失败行', async () => {
    renderSection([
      entry({
        formatId: 'mihomo',
        lastError: '订阅引擎返回 404',
        lastFailedAt: new Date().toISOString(),
      }),
      entry({ formatId: 'shadowrocket' }),
    ]);
    await screen.findByText('Clash.Meta (mihomo)');
    expect(screen.queryByRole('button', { name: '展开' })).toBeNull();
    expect(screen.getAllByText(/上次失败/)).toHaveLength(1);
  });

  it('空态显示暂无内容快照，清除按钮 aria-disabled 且不打开确认框', async () => {
    const user = userEvent.setup();
    renderSection([]);
    expect(await screen.findByText('暂无内容快照')).toBeInTheDocument();
    expect(screen.getByText('公开链接生成成功后写入。')).toBeInTheDocument();
    const trigger = screen.getByRole('button', { name: '清除内容快照' });
    expect(trigger).toHaveAttribute('aria-disabled', 'true');
    await user.click(trigger);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(apiMocks.clearAggregateContentCache).not.toHaveBeenCalled();
  });
});

describe('内容快照区：加载与错误', () => {
  it('加载中显示 role=status，失败显示内联错误并可重试', async () => {
    const pending = deferred<unknown>();
    apiMocks.aggregate.mockReturnValueOnce(pending.promise);
    renderWithProviders(<AggregateContentCacheSection aggregate={aggregate()} formats={FORMATS} />);
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.getByText('正在加载内容快照')).toBeInTheDocument();

    apiMocks.aggregate.mockRejectedValueOnce(new Error('网络不可用'));
    renderWithProviders(<AggregateContentCacheComponentReload />);
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(/内容快照加载失败：网络不可用/)).toBeInTheDocument();
    apiMocks.aggregate.mockResolvedValueOnce({ data: { ...aggregate(), contentCache: [] } });
    await userEvent.click(within(alert).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(apiMocks.aggregate).toHaveBeenCalledTimes(3));
  });
});

function AggregateContentCacheComponentReload() {
  return <AggregateContentCacheSection aggregate={aggregate()} formats={FORMATS} />;
}

describe('内容快照区：清除确认', () => {
  it('取消不发请求、行不变，焦点回到触发按钮', async () => {
    const user = userEvent.setup();
    renderSection([entry({ formatId: 'mihomo' })]);
    await screen.findByText('Clash.Meta (mihomo)');
    const trigger = screen.getByRole('button', { name: '清除内容快照' });
    await user.click(trigger);
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('清除内容快照？')).toBeInTheDocument();
    expect(within(dialog).getByText(/源故障时无法回退，直到下一次成功生成/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(apiMocks.clearAggregateContentCache).not.toHaveBeenCalled();
    expect(screen.getByText('Clash.Meta (mihomo)')).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('确认后只调用一次；成功清空空态并提示清除数量', async () => {
    const user = userEvent.setup();
    const pending = deferred<void>();
    apiMocks.clearAggregateContentCache.mockReturnValueOnce(pending.promise);
    renderSection([entry({ formatId: 'mihomo' }), entry({ formatId: 'shadowrocket' })]);
    await screen.findByText('Clash.Meta (mihomo)');
    apiMocks.aggregate.mockResolvedValue({ data: { ...aggregate(), contentCache: [] } });
    await user.click(screen.getByRole('button', { name: '清除内容快照' }));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: '确认清除' });
    await user.click(confirm);
    expect(apiMocks.clearAggregateContentCache).toHaveBeenCalledTimes(1);
    expect(apiMocks.clearAggregateContentCache).toHaveBeenCalledWith(12);
    await user.click(confirm);
    expect(apiMocks.clearAggregateContentCache).toHaveBeenCalledTimes(1);
    pending.resolve();
    apiMocks.aggregate.mockResolvedValue({ data: { ...aggregate(), contentCache: [] } });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(toastMocks.success).toHaveBeenCalledWith('内容快照已清除');
    expect(await screen.findByText('暂无内容快照')).toBeInTheDocument();
  });
});

describe('内容快照区：清除结果与失败', () => {
  it('204 空响应也按成功处理并清空列表', async () => {
    const user = userEvent.setup();
    apiMocks.clearAggregateContentCache.mockResolvedValueOnce(undefined);
    renderSection([entry({ formatId: 'mihomo' })]);
    await screen.findByText('Clash.Meta (mihomo)');
    apiMocks.aggregate.mockResolvedValue({ data: { ...aggregate(), contentCache: [] } });
    await user.click(screen.getByRole('button', { name: '清除内容快照' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: '确认清除' }),
    );
    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith('内容快照已清除'));
    expect(await screen.findByText('暂无内容快照')).toBeInTheDocument();
  });

  it('失败时确认框保持、内联 alert 与 toast，行不变', async () => {
    const user = userEvent.setup();
    apiMocks.clearAggregateContentCache.mockRejectedValueOnce(new Error('请求失败'));
    renderSection([entry({ formatId: 'mihomo' })]);
    await screen.findByText('Clash.Meta (mihomo)');
    await user.click(screen.getByRole('button', { name: '清除内容快照' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '确认清除' }));
    const alert = await within(dialog).findByRole('alert');
    expect(within(alert).getByText('请求失败')).toBeInTheDocument();
    expect(toastMocks.error).toHaveBeenCalledWith('内容快照清除失败', '请求失败');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('Clash.Meta (mihomo)')).toBeInTheDocument();
  });
});

describe('内容快照区：刷新（R10）', () => {
  it('刷新按钮重新读取详情；失败且已有数据时保留列表并显示提示', async () => {
    const user = userEvent.setup();
    apiMocks.aggregate
      .mockResolvedValueOnce({
        data: {
          ...aggregate(),
          contentCache: [
            entry({
              formatId: 'mihomo',
              bytes: 6144,
              lastFailedAt: new Date().toISOString(),
              lastError: '旧失败',
            }),
          ],
        },
      })
      .mockResolvedValueOnce({
        data: {
          ...aggregate(),
          contentCache: [
            entry({ formatId: 'mihomo', bytes: 6144, lastFailedAt: null, lastError: '' }),
          ],
        },
      })
      .mockRejectedValueOnce(new Error('网络不可用'));
    renderWithProviders(<AggregateContentCacheSection aggregate={aggregate()} formats={FORMATS} />);
    expect(await screen.findByText('6.0 KB')).toBeInTheDocument();
    expect(screen.getByText(/上次失败/)).toBeInTheDocument();
    const refresh = screen.getByRole('button', { name: '刷新内容快照' });
    expect(refresh).toHaveAttribute('title', '重新读取快照与失败信息');
    await user.click(refresh);
    await waitFor(() => expect(screen.queryByText(/上次失败/)).not.toBeInTheDocument());
    expect(screen.getByText('6.0 KB')).toBeInTheDocument();

    await user.click(refresh);
    expect(await screen.findByText('刷新失败，显示上次结果。')).toBeInTheDocument();
    expect(screen.getByText('6.0 KB')).toBeInTheDocument();
  });
});
