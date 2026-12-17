import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Aggregate, RuleFormat } from '@/pages/aggregates/aggregate-types';
import { renderWithProviders } from '@/test/utils';
import { AggregateContentQualitySection } from './aggregate-content-quality';
import type {
  QualityChange,
  QualityFailure,
  QualityFormatView,
  QualityPoint,
  QualityTrendPoint,
} from './aggregate-quality-model';

const apiMocks = vi.hoisted(() => ({ aggregate: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: apiMocks }));

const STATS_AT = '2026-12-08T02:00:00.000Z';
const FORMATS: RuleFormat[] = [
  { id: 'mihomo', label: 'Clash.Meta (mihomo)' },
  { id: 'singbox', label: 'sing-box' },
];

function aggregate(overrides: Partial<Aggregate> = {}): Aggregate {
  return {
    id: 21,
    slug: 'demo-quality',
    name: '演示质量聚合',
    kind: 'substore',
    collection: 'default',
    config: {},
    ruleIds: [],
    rulePolicies: {},
    options: {},
    enabled: true,
    hidden: false,
    revision: 1,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-08T00:00:00.000Z',
    subscriptions: ['节点'],
    publicPath: '/sub/demo-quality',
    stats: {},
    ...overrides,
  };
}

function point(overrides: Partial<QualityPoint> = {}): QualityPoint {
  return {
    format: 'mihomo',
    statsAt: STATS_AT,
    nodeCount: 128,
    dedupeCount: 120,
    duplicateCount: 8,
    protocolCounts: { ss: 100, vmess: 28 },
    regionCounts: { 香港: 100, 日本: 28 },
    memberSequence: 'seq-a',
    partial: false,
    ...overrides,
  };
}

function change(overrides: Partial<QualityChange> = {}): QualityChange {
  return {
    kind: 'changed',
    totalDelta: 3,
    percent: 2,
    previousCount: 125,
    protocolDelta: { ss: 3 },
    regionDelta: {},
    ...overrides,
  };
}

function failure(category = 'parse_failed', at = '2026-12-08T03:00:00.000Z'): QualityFailure {
  return { category, at };
}

function view(format: string, overrides: Partial<QualityFormatView> = {}): QualityFormatView {
  return {
    format,
    latest: null,
    failure: null,
    change: null,
    dropped: false,
    seriesChanged: false,
    trend: [],
    ...overrides,
  };
}

function trendPoint(at: string, nodeCount: number): QualityTrendPoint {
  return { at, nodeCount };
}

function response(
  formats: QualityFormatView[],
  contentCache: Array<{ formatId: string }> = [],
  extra: Record<string, unknown> = {},
) {
  return {
    data: {
      ...aggregate(),
      contentCache,
      quality: { latest: null, formats },
      ...extra,
    },
  };
}

function renderSection(value: unknown) {
  apiMocks.aggregate.mockResolvedValue(value);
  return renderWithProviders(
    <AggregateContentQualitySection aggregate={aggregate()} formats={FORMATS} />,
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

function listRows(name: string): string[][] {
  const list = screen.getByRole('list', { name });
  return within(list)
    .getAllByRole('listitem')
    .map((item) => Array.from(item.querySelectorAll('span')).map((span) => span.textContent || ''));
}

beforeEach(() => {
  apiMocks.aggregate.mockReset();
});

describe('内容质量区：加载、错误与空态', () => {
  it('首次加载显示骨架并标记 aria-busy', () => {
    const pending = deferred<unknown>();
    apiMocks.aggregate.mockReturnValueOnce(pending.promise);
    renderWithProviders(
      <AggregateContentQualitySection aggregate={aggregate()} formats={FORMATS} />,
    );
    const section = screen.getByTestId('aggregate-content-quality');
    expect(within(section).getByRole('status')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('正在加载内容质量')).toBeInTheDocument();
    expect(screen.getByText('内容质量')).toBeInTheDocument();
  });

  it('读取失败显示 InlineError，重试重新请求', async () => {
    const user = userEvent.setup();
    apiMocks.aggregate.mockRejectedValueOnce(new Error('网络不可用'));
    renderWithProviders(
      <AggregateContentQualitySection aggregate={aggregate()} formats={FORMATS} />,
    );
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('统计读取失败：网络不可用')).toBeInTheDocument();
    apiMocks.aggregate.mockResolvedValueOnce(
      response([view('mihomo', { latest: point(), change: { kind: 'first' } })]),
    );
    await user.click(within(alert).getByRole('button', { name: '重试' }));
    expect(await screen.findByText('128')).toBeInTheDocument();
    expect(apiMocks.aggregate).toHaveBeenCalledTimes(2);
  });

  it('无统计且无快照显示通用空态', async () => {
    renderSection(response([view('mihomo'), view('singbox')]));
    expect(await screen.findByText('暂无统计')).toBeInTheDocument();
    expect(
      screen.getByText('mihomo / sing-box 链接成功拉取后自动统计；其他格式暂不支持解析。'),
    ).toBeInTheDocument();
  });

  it('快照有受支持格式但无统计显示待首次', async () => {
    renderSection(response([view('mihomo'), view('singbox')], [{ formatId: 'mihomo' }]));
    expect(await screen.findByText('统计将在生成后几秒内出现')).toBeInTheDocument();
    expect(screen.getByText('刷新可读取最新结果。')).toBeInTheDocument();
  });

  it('快照只有非受支持格式显示不支持', async () => {
    renderSection(response([view('mihomo'), view('singbox')], [{ formatId: 'json' }]));
    expect(await screen.findByText('该格式暂不支持解析')).toBeInTheDocument();
    expect(
      screen.getByText('仅统计 mihomo 与 sing-box；公开链接内容不受影响。'),
    ).toBeInTheDocument();
  });
});

describe('内容质量区：失败与状态注记', () => {
  it('失败但有历史：保留统计并在失败行给出类别与时间', async () => {
    renderSection(
      response([
        view('mihomo', { latest: point(), failure: failure(), change: { kind: 'first' } }),
      ]),
    );
    expect(await screen.findByText('128')).toBeInTheDocument();
    const line = screen.getByText(/最近统计失败：解析失败/);
    expect(line).toHaveTextContent('2026/12/08');
    expect(screen.queryByText('暂无可用统计。生成成功一次后重新统计。')).toBeNull();
  });

  it('失败且无历史：显示失败说明与暂无可用统计', async () => {
    renderSection(response([view('mihomo', { failure: failure('too_large') })]));
    expect(await screen.findByText(/最近统计失败：内容过大/)).toBeInTheDocument();
    expect(screen.getByText('暂无可用统计。生成成功一次后重新统计。')).toBeInTheDocument();
  });

  it('部分结果不使用骤降提示', async () => {
    renderSection(
      response([
        view('mihomo', {
          latest: point({ partial: true }),
          change: change(),
          dropped: true,
        }),
      ]),
    );
    expect(await screen.findByText('部分结果，未参与骤降判定。')).toBeInTheDocument();
    expect(screen.queryByText('达到骤降阈值。')).toBeNull();
    expect(screen.queryByText('骤降', { exact: true })).toBeNull();
  });

  it('成员已变更时替换变化块且不显示骤降', async () => {
    renderSection(
      response([
        view('mihomo', {
          latest: point(),
          change: change(),
          dropped: true,
          seriesChanged: true,
        }),
      ]),
    );
    expect(await screen.findByText(/成员已变更/)).toBeInTheDocument();
    expect(screen.getByText(/下一次成功生成后开始新序列/)).toBeInTheDocument();
    expect(screen.queryByText('达到骤降阈值。')).toBeNull();
    expect(screen.queryByText('骤降', { exact: true })).toBeNull();
  });
});

describe('内容质量区：0 节点与刷新失败', () => {
  it('0 节点显示警告并隐藏两个分布区，趋势保留', async () => {
    const trend = [
      trendPoint('2026-12-08T01:00:00.000Z', 5),
      trendPoint('2026-12-08T02:00:00.000Z', 0),
    ];
    renderSection(
      response([
        view('mihomo', {
          latest: point({
            nodeCount: 0,
            dedupeCount: 0,
            duplicateCount: 0,
            protocolCounts: {},
            regionCounts: {},
          }),
          change: { kind: 'first' },
          trend,
        }),
      ]),
    );
    expect(await screen.findByText('订阅没有解析到代理节点')).toBeInTheDocument();
    expect(screen.queryByText('协议分布')).toBeNull();
    expect(screen.queryByText('地区分布')).toBeNull();
    expect(await screen.findByRole('img', { name: /当前序列 2 个统计点/ })).toBeInTheDocument();
  });

  it('刷新失败但有旧数据：保留统计并显示刷新失败提示', async () => {
    const user = userEvent.setup();
    apiMocks.aggregate.mockResolvedValueOnce(
      response([view('mihomo', { latest: point(), change: { kind: 'first' } })]),
    );
    renderWithProviders(
      <AggregateContentQualitySection aggregate={aggregate()} formats={FORMATS} />,
    );
    expect(await screen.findByText('128')).toBeInTheDocument();
    apiMocks.aggregate.mockRejectedValueOnce(new Error('刷新失败'));
    await user.click(screen.getByRole('button', { name: '刷新统计' }));
    expect(await screen.findByText('统计刷新失败：显示上次结果。')).toBeInTheDocument();
    expect(screen.getByText('128')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('内容质量区：格式切换', () => {
  it('两种格式都有统计时默认最近成功，切换后原地更新', async () => {
    const user = userEvent.setup();
    renderSection(
      response([
        view('mihomo', {
          latest: point({ statsAt: '2026-12-08T02:00:00.000Z', nodeCount: 128 }),
          change: { kind: 'first' },
        }),
        view('singbox', {
          latest: point({
            format: 'singbox',
            statsAt: '2026-12-08T03:00:00.000Z',
            nodeCount: 64,
          }),
          change: { kind: 'first' },
        }),
      ]),
    );
    expect(await screen.findByText('64')).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: '统计格式' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'sing-box' })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: 'mihomo' }));
    expect(await screen.findByText('128')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'mihomo' })).toBeChecked();
  });

  it('同一时刻都有统计时 mihomo 优先', async () => {
    renderSection(
      response([
        view('singbox', {
          latest: point({ format: 'singbox', nodeCount: 64 }),
          change: { kind: 'first' },
        }),
        view('mihomo', { latest: point({ nodeCount: 128 }), change: { kind: 'first' } }),
      ]),
    );
    expect(await screen.findByText('128')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'mihomo' })).toBeChecked();
  });

  it('只有一种格式有统计时不显示 radiogroup，另一种失败不提示', async () => {
    renderSection(
      response([
        view('mihomo', { latest: point(), change: { kind: 'first' } }),
        view('singbox', { failure: failure() }),
      ]),
    );
    expect(await screen.findByText('128')).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.getByText('mihomo')).toBeInTheDocument();
    expect(screen.queryByText(/最近统计失败/)).toBeNull();
  });
});

describe('内容质量区：刷新与趋势', () => {
  it('刷新按钮只读重新请求并更新结果', async () => {
    const user = userEvent.setup();
    apiMocks.aggregate.mockResolvedValueOnce(
      response([view('mihomo', { latest: point(), change: { kind: 'first' } })]),
    );
    renderWithProviders(
      <AggregateContentQualitySection aggregate={aggregate()} formats={FORMATS} />,
    );
    expect(await screen.findByText('128')).toBeInTheDocument();
    const refresh = screen.getByRole('button', { name: '刷新统计' });
    expect(refresh).toHaveAttribute('title', '只读刷新，不重新计算');
    apiMocks.aggregate.mockResolvedValueOnce(
      response([view('mihomo', { latest: point({ nodeCount: 130 }), change: { kind: 'first' } })]),
    );
    await user.click(refresh);
    expect(await screen.findByText('130')).toBeInTheDocument();
    expect(apiMocks.aggregate).toHaveBeenCalledTimes(2);
    expect(apiMocks.aggregate).toHaveBeenLastCalledWith(21, expect.anything());
  });
});

describe('内容质量区：趋势', () => {
  it('趋势不足 2 点只给提示', async () => {
    renderSection(
      response([
        view('mihomo', {
          latest: point(),
          change: { kind: 'first' },
          trend: [trendPoint('2026-12-08T02:00:00.000Z', 128)],
        }),
      ]),
    );
    expect(await screen.findByText('继续使用后显示趋势。')).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('趋势 ≥2 点显示摘要、图表替代文本与数据表 caption', async () => {
    const user = userEvent.setup();
    renderSection(
      response([
        view('mihomo', {
          latest: point(),
          change: { kind: 'first' },
          trend: [
            trendPoint('2026-12-08T10:00:00.000Z', 132),
            trendPoint('2026-12-08T11:00:00.000Z', 90),
            trendPoint('2026-12-08T12:00:00.000Z', 128),
          ],
        }),
      ]),
    );
    expect(
      await screen.findByText('当前序列 3 个统计点 · 最高 132 · 最低 90 · 最新 128'),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('img', {
        name: '节点数趋势：当前序列 3 个统计点，从 132 到 128，最高 132，最低 90。',
      }),
    ).toBeInTheDocument();
    await user.click(screen.getByTestId('chart-data-table'));
    expect(screen.getByText('节点数趋势数据表')).toBeInTheDocument();
  });
});

describe('内容质量区：分布与隐私', () => {
  it('协议/地区按计数降序、其他/未知最后，合计取节点数', async () => {
    renderSection(
      response([
        view('mihomo', {
          latest: point({
            nodeCount: 10,
            dedupeCount: 9,
            duplicateCount: 1,
            protocolCounts: { vmess: 3, ss: 5, trojan: 2, 其他: 99 },
            regionCounts: { 日本: 2, 香港: 5, 未知: 99 },
          }),
          change: { kind: 'first' },
        }),
      ]),
    );
    expect(await screen.findByText('协议分布')).toBeInTheDocument();
    expect(listRows('协议分布')).toEqual([
      ['ss', '5'],
      ['vmess', '3'],
      ['trojan', '2'],
      ['其他', '99'],
    ]);
    expect(listRows('地区分布')).toEqual([
      ['香港', '5'],
      ['日本', '2'],
      ['未知', '99'],
    ]);
    expect(screen.getByText('合计 10')).toBeInTheDocument();
  });

  it('DOM 与属性不出现节点级哨兵字段', async () => {
    const dirty = point({ memberSequence: 'sequence-sentinel' }) as QualityPoint &
      Record<string, unknown>;
    Object.assign(dirty, {
      server: 'server-sentinel',
      uuid: 'uuid-sentinel',
      password: 'password-sentinel',
      sni: 'sni-sentinel',
      path: 'path-sentinel',
      token: 'token-sentinel',
      name: 'node-sentinel',
    });
    renderSection(
      response([view('mihomo', { latest: dirty, change: { kind: 'first' } })], [], {
        slug: 'slug-sentinel',
      }),
    );
    expect(await screen.findByText('128')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/sentinel/);
    const attributes = Array.from(document.querySelectorAll('*'))
      .flatMap((element) => Array.from(element.attributes).map((attribute) => attribute.value))
      .join(' ');
    expect(attributes).not.toMatch(/sentinel/);
  });
});
