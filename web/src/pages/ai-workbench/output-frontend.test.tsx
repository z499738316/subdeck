/**
 * 产出前端组件测试（Phase 3 批 3，02-ui §4 / AC-01~AC-07）：
 * 右栏产出段（三态 / 紧凑 / 完整 / 均停用 / 开关经提案 / 新建预填 / 未开启说明）、
 * 详情字段（三类 + 畸形防御 + 渠道隐私）、内容分区（报表 / 复盘分段 / 空态原因 / 导出入口 /
 * 超长降级 / 节点超限）、只读抽屉（标题 / 芯片 / 底栏 / 零写入口 / 404 / 失败重试 / 骨架）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';

vi.mock('@/lib/api/ai-workbench', () => ({
  aiWorkbenchApi: { outputList: vi.fn(), outputGet: vi.fn(), outputReadings: vi.fn() },
  aiWorkbenchConfigApi: {},
}));

import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import { ApiError } from '@/lib/errors';
import type { OutputDetail, OutputListItem } from './use-outputs';
import { OutputSection } from './output-section';
import { OutputDetailFields } from './output-detail-fields';
import { OutputContentSection } from './output-content-section';
import { OutputContentText } from './output-content-text';
import { OutputDetailDrawer } from './output-detail-drawer';

const outputListMock = aiWorkbenchApi.outputList as unknown as ReturnType<typeof vi.fn>;
const outputGetMock = aiWorkbenchApi.outputGet as unknown as ReturnType<typeof vi.fn>;
const outputReadingsMock = aiWorkbenchApi.outputReadings as unknown as ReturnType<typeof vi.fn>;

const NOW = new Date(2026, 11, 28, 9, 5).getTime();
const HOUR = 3_600_000;
const DAY = 86_400_000;
const NEW_PREFILL = '新建产出：每周一 9 点生成上周 AI 费用周报，发到飞书';
const OFF_NOTICE = '自动运行未开启，报表与复盘不会生成；看板读数不受影响';

function listItem(overrides: Partial<OutputListItem> = {}): OutputListItem {
  return {
    id: 1,
    title: '产出',
    type: 'report',
    schedule: null,
    enabled: true,
    lastGeneratedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    scheduleDescription: null,
    ...overrides,
  };
}

function detail(overrides: Partial<OutputDetail> = {}): OutputDetail {
  return {
    id: 1,
    title: '产出',
    type: 'report',
    schedule: null,
    enabled: true,
    lastGeneratedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    scheduleDescription: null,
    definition: {},
    delivery: {},
    channelNames: [],
    content: null,
    sourceEventLabel: null,
    ...overrides,
  };
}

function emptyReadings(id = 1) {
  return {
    outputId: id,
    range: '24h' as const,
    granularityMs: HOUR,
    generatedAt: NOW,
    windowStart: NOW - 24 * HOUR,
    windowEnd: NOW,
    coverageStart: NOW - 24 * HOUR,
    empty: true,
    coverageNote: null,
    metrics: [],
  };
}

const onPrefill = vi.fn();
const onOpenDetail = vi.fn();

function renderSection(schedulerEnabled: boolean | null = true): void {
  renderWithProviders(
    <OutputSection
      schedulerEnabled={schedulerEnabled}
      onPrefill={onPrefill}
      onOpenDetail={onOpenDetail}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  onPrefill.mockReset();
  onOpenDetail.mockReset();
  outputListMock.mockResolvedValue({ data: [] });
  outputGetMock.mockResolvedValue({ data: detail() });
  outputReadingsMock.mockResolvedValue({ data: emptyReadings() });
});

describe('右栏产出段：三态', () => {
  it('空态显示说明且保留「＋ 新建」', async () => {
    renderSection();
    expect(await screen.findByText('还没有产出')).toBeInTheDocument();
    expect(screen.getByText('在对话里描述即可创建')).toBeInTheDocument();
    expect(screen.getByTestId('output-new')).toHaveTextContent('＋ 新建');
    expect(screen.getByTestId('output-new')).toHaveAttribute('aria-label', '新建产出');
    expect(screen.getByText('产出 · 0 个启用')).toBeInTheDocument();
    expect(screen.queryByText('产出将在后续版本提供')).toBeNull();
  });

  it('加载态显示 3 条骨架与忙碌标记', async () => {
    outputListMock.mockImplementation(() => new Promise(() => {}));
    renderSection();
    const skeleton = await screen.findByTestId('output-skeleton');
    expect(skeleton).toHaveAttribute('role', 'status');
    expect(skeleton).toHaveAttribute('aria-busy', 'true');
    expect(skeleton.querySelectorAll('.sd-skeleton')).toHaveLength(6);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('产出');
  });

  it('失败态显示产出读取失败并支持重试恢复', async () => {
    outputListMock
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ data: [listItem({ id: 1, title: '报表一' })] });
    renderSection();
    const error = await screen.findByTestId('output-error');
    expect(error).toHaveTextContent('产出读取失败');
    expect(screen.getByTestId('output-new')).toBeInTheDocument();
    fireEvent.click(within(error).getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('button', { name: '查看产出「报表一」' })).toBeInTheDocument();
  });
});

describe('右栏产出段：紧凑与均停用', () => {
  it('紧凑只列启用、最多 3 条、id 倒序，hidden 含停用', async () => {
    outputListMock.mockResolvedValue({
      data: [
        listItem({ id: 1, title: '报表一', type: 'report', enabled: true }),
        listItem({ id: 5, title: '报表五', type: 'report', enabled: false }),
        listItem({ id: 4, title: '看板四', type: 'widget', enabled: true }),
        listItem({ id: 3, title: '看板三', type: 'widget', enabled: false }),
        listItem({ id: 2, title: '复盘二', type: 'postmortem', enabled: true }),
      ],
    });
    renderSection();
    await screen.findByRole('button', { name: '查看产出「看板四」' });
    const ids = screen
      .getAllByTestId('output-item')
      .map((node) => node.getAttribute('data-output-id'));
    expect(ids).toEqual(['4', '2', '1']);
    expect(screen.queryByText('报表五')).toBeNull();
    expect(screen.getByText('产出 · 3 个启用')).toBeInTheDocument();
    const viewAll = screen.getByTestId('output-view-all');
    expect(viewAll).toHaveTextContent('另有 2 个');
    expect(viewAll).toHaveTextContent('查看全部 5 个 →');
    expect(viewAll).toHaveAttribute('aria-label', '查看全部 5 个产出');
  });

  it('启用 0 且总数 > 0 显示均停用行并保留查看全部', async () => {
    outputListMock.mockResolvedValue({
      data: [
        listItem({ id: 1, title: '停用一', enabled: false }),
        listItem({ id: 2, title: '停用二', enabled: false }),
      ],
    });
    renderSection();
    expect(await screen.findByTestId('output-all-disabled')).toHaveTextContent('2 个产出均停用');
    expect(screen.queryAllByTestId('output-item')).toHaveLength(0);
    expect(screen.getByTestId('output-view-all')).toHaveTextContent('查看全部 2 个 →');
  });
});

describe('右栏产出段：完整模式', () => {
  it('完整模式启用在前、停用条目带 · 停用', async () => {
    outputListMock.mockResolvedValue({
      data: [
        listItem({ id: 1, title: '报表一', enabled: true }),
        listItem({ id: 5, title: '报表五', enabled: false }),
        listItem({ id: 4, title: '看板四', type: 'widget', enabled: true }),
        listItem({ id: 3, title: '看板三', type: 'widget', enabled: false }),
      ],
    });
    renderSection();
    await screen.findByRole('button', { name: '查看产出「看板四」' });
    fireEvent.click(screen.getByTestId('output-view-all'));
    await waitFor(() => expect(screen.getAllByTestId('output-item')).toHaveLength(4));
    const ids = screen
      .getAllByTestId('output-item')
      .map((node) => node.getAttribute('data-output-id'));
    expect(ids).toEqual(['4', '1', '5', '3']);
    expect(screen.queryByTestId('output-view-all')).toBeNull();
    expect(screen.getByRole('button', { name: '查看产出「报表五」' }).textContent).toContain(
      '· 停用',
    );
    expect(screen.getByRole('switch', { name: '启用产出「报表五」' })).toBeInTheDocument();
  });

  it('完整模式每批 20 条并显示其余 N 个', async () => {
    outputListMock.mockResolvedValue({
      data: Array.from({ length: 25 }, (_, index) =>
        listItem({ id: index + 1, title: `报表 ${index + 1}` }),
      ),
    });
    renderSection();
    await screen.findByRole('button', { name: '查看产出「报表 25」' });
    fireEvent.click(screen.getByTestId('output-view-all'));
    await waitFor(() => expect(screen.getAllByTestId('output-item')).toHaveLength(20));
    const more = screen.getByRole('button', { name: '显示其余 5 个' });
    fireEvent.click(more);
    await waitFor(() => expect(screen.getAllByTestId('output-item')).toHaveLength(25));
  });
});

async function renderAllTypes(): Promise<void> {
  outputListMock.mockResolvedValue({
    data: [
      listItem({
        id: 1,
        title: '周报',
        type: 'report',
        schedule: '0 9 * * 1',
        scheduleDescription: '每周一 09:00',
        lastGeneratedAt: NOW - HOUR,
      }),
      listItem({
        id: 2,
        title: '月报',
        type: 'report',
        schedule: '0 9 1 * *',
        scheduleDescription: null,
        lastGeneratedAt: null,
      }),
      listItem({
        id: 3,
        title: '复盘甲',
        type: 'postmortem',
        lastGeneratedAt: NOW - 2 * DAY,
      }),
      listItem({ id: 4, title: '复盘乙', type: 'postmortem', lastGeneratedAt: null }),
      listItem({ id: 5, title: '看板丙', type: 'widget' }),
    ],
  });
  renderSection();
  await screen.findByRole('button', { name: '查看产出「看板丙」' });
  fireEvent.click(screen.getByTestId('output-view-all'));
  await waitFor(() => expect(screen.getAllByTestId('output-item')).toHaveLength(5));
}

describe('右栏产出段：条目字段与控件', () => {
  it('两控件可访问名、类型徽标与第二行三类文案（含表达式回退）', async () => {
    await renderAllTypes();
    expect(screen.getByRole('button', { name: '查看产出「周报」' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: '停用产出「周报」' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '查看产出「看板丙」' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: '停用产出「看板丙」' })).toBeInTheDocument();
    const reportRow = screen.getByRole('button', { name: '查看产出「周报」' });
    expect(within(reportRow).getByText('报表')).toBeInTheDocument();
    expect(reportRow.textContent).toContain('每周一 09:00 · 最近 ');
    const fallbackRow = screen.getByRole('button', { name: '查看产出「月报」' });
    expect(fallbackRow.textContent).toContain('0 9 1 * *');
    expect(fallbackRow.textContent).toContain('· 尚未生成');
    expect(fallbackRow.querySelector('[title*="按服务器时间"]')).not.toBeNull();
    expect(within(fallbackRow).getByText('0 9 1 * *').className).toContain('font-mono');
    const postmortemRow = screen.getByRole('button', { name: '查看产出「复盘甲」' });
    expect(postmortemRow.textContent).toContain('取证草稿 · ');
    expect(within(postmortemRow).getByText('复盘')).toBeInTheDocument();
    const postmortemEmpty = screen.getByRole('button', { name: '查看产出「复盘乙」' });
    expect(postmortemEmpty.textContent).toContain('尚未生成取证草稿');
    const widgetRow = screen.getByRole('button', { name: '查看产出「看板丙」' });
    expect(widgetRow.textContent).toContain('按需读数');
    expect(within(widgetRow).getByText('看板')).toBeInTheDocument();
  });

  it('点击条目主体回调 onOpenDetail（含入口元素）', async () => {
    outputListMock.mockResolvedValue({ data: [listItem({ id: 1, title: '周报' })] });
    renderSection();
    const row = await screen.findByRole('button', { name: '查看产出「周报」' });
    fireEvent.click(row);
    expect(onOpenDetail).toHaveBeenCalledTimes(1);
    expect(onOpenDetail.mock.calls[0][0]).toMatchObject({ id: 1, title: '周报' });
    expect(onOpenDetail.mock.calls[0][1]).toBe(row);
  });
});

describe('右栏产出段：总开关说明与新建预填', () => {
  it('总开关关闭显示说明行且无「去开启」链接，开启或 null 不显示', async () => {
    const { unmount } = renderWithProviders(
      <OutputSection schedulerEnabled={false} onPrefill={onPrefill} onOpenDetail={onOpenDetail} />,
    );
    await screen.findByTestId('output-section');
    const section = screen.getByTestId('output-section');
    expect(section).toHaveTextContent(OFF_NOTICE);
    expect(section.textContent).not.toContain('去开启');
    expect(within(section).queryByRole('link')).toBeNull();
    unmount();
    for (const state of [true, null] as const) {
      const rendered = renderWithProviders(
        <OutputSection
          schedulerEnabled={state}
          onPrefill={onPrefill}
          onOpenDetail={onOpenDetail}
        />,
      );
      await screen.findByTestId('output-section');
      expect(screen.getByTestId('output-section').textContent).not.toContain(OFF_NOTICE);
      rendered.unmount();
    }
  });

  it('「＋ 新建」只预填固定文案且不带引用', async () => {
    renderSection();
    await screen.findByText('还没有产出');
    fireEvent.click(screen.getByTestId('output-new'));
    expect(onPrefill).toHaveBeenCalledTimes(1);
    expect(onPrefill).toHaveBeenCalledWith({
      kind: 'new',
      prefix: NEW_PREFILL,
      reference: null,
      announce: '新建产出：',
    });
  });
});

describe('右栏产出段：开关经提案', () => {
  it('点击开关不翻转 → 说明弹窗 → 去对话预填停用前缀与引用', async () => {
    outputListMock.mockResolvedValue({
      data: [listItem({ id: 7, title: '成本周报', enabled: true })],
    });
    renderSection();
    const toggle = await screen.findByRole('switch', { name: '停用产出「成本周报」' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);
    const dialog = await screen.findByTestId('output-toggle-dialog');
    expect(dialog).toHaveTextContent('启停经提案');
    expect(dialog).toHaveTextContent('停用提案');
    expect(dialog).toHaveTextContent('批准后「成本周报」才会停用');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(onPrefill).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '去对话' }));
    await waitFor(() => expect(onPrefill).toHaveBeenCalledTimes(1));
    expect(onPrefill).toHaveBeenCalledWith({
      kind: 'toggle',
      prefix: '停用产出「成本周报」：',
      reference: { type: 'output', id: '7', label: '产出「成本周报」' },
      announce: '停用产出「成本周报」：发送后生成提案',
    });
  });

  it('取消不触发预填', async () => {
    outputListMock.mockResolvedValue({
      data: [listItem({ id: 7, title: '成本周报', enabled: true })],
    });
    renderSection();
    fireEvent.click(await screen.findByRole('switch', { name: '停用产出「成本周报」' }));
    const dialog = await screen.findByTestId('output-toggle-dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByTestId('output-toggle-dialog')).toBeNull());
    expect(onPrefill).not.toHaveBeenCalled();
  });

  it('停用条目走完整模式后可点启用，弹窗与预填为启用语义', async () => {
    outputListMock.mockResolvedValue({
      data: [listItem({ id: 8, title: '旧看板', type: 'widget', enabled: false })],
    });
    renderSection();
    await screen.findByTestId('output-all-disabled');
    fireEvent.click(screen.getByTestId('output-view-all'));
    const toggle = await screen.findByRole('switch', { name: '启用产出「旧看板」' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);
    const dialog = await screen.findByTestId('output-toggle-dialog');
    expect(dialog).toHaveTextContent('启用提案');
    expect(dialog).toHaveTextContent('批准后「旧看板」才会启用');
    fireEvent.click(within(dialog).getByRole('button', { name: '去对话' }));
    await waitFor(() => expect(onPrefill).toHaveBeenCalledTimes(1));
    expect(onPrefill.mock.calls[0][0]).toMatchObject({
      prefix: '启用产出「旧看板」：',
      reference: { type: 'output', id: '8', label: '产出「旧看板」' },
    });
  });
});

function fieldMap(): Record<string, string> {
  const dl = screen.getByTestId('output-detail-fields');
  const map: Record<string, string> = {};
  for (const dt of dl.querySelectorAll('dt')) {
    map[dt.textContent ?? ''] = dt.nextElementSibling?.textContent ?? '';
  }
  return map;
}

describe('产物详情定义列表（OutputDetailFields）', () => {
  it('看板字段：指标 / 窗口 / 展示方式 / 单位 / 创建时间', () => {
    renderWithProviders(
      <OutputDetailFields
        detail={detail({
          type: 'widget',
          definition: {
            metrics: ['traffic.requests', 'traffic.bytes'],
            range: '7d',
            display: { chart: 'bar', unit: 'TB' },
          },
        })}
      />,
    );
    const map = fieldMap();
    expect(Object.keys(map)).toEqual(['指标', '时间窗口', '展示方式', '单位', '创建时间']);
    expect(map['指标']).toBe('访问请求数、流量字节数');
    expect(map['时间窗口']).toBe('近 7 天');
    expect(map['展示方式']).toBe('柱状图');
    expect(map['单位']).toBe('TB');
    expect(map['创建时间']).toBe('2026/12/28 09:05');
  });

  it('看板未填单位显示「无」', () => {
    renderWithProviders(
      <OutputDetailFields
        detail={detail({
          type: 'widget',
          definition: { metrics: ['ai.cost'], range: '1h', display: { chart: 'line' } },
        })}
      />,
    );
    expect(fieldMap()['单位']).toBe('无');
  });
});

describe('产物详情定义列表：报表字段', () => {
  it('报表字段：种类 / 周期 / 计划（可读 + 原表达式）/ 投递 · 附深链，且不含渠道地址与编号', () => {
    renderWithProviders(
      <OutputDetailFields
        detail={detail({
          type: 'report',
          schedule: '0 9 * * 1',
          scheduleDescription: '每周一 09:00',
          definition: {
            reportKind: 'ai_cost',
            period: 'week',
            secretNote: 'https://secret.example/definition',
          } as never,
          channelNames: ['渠道A', '渠道B'],
          delivery: {
            channelIds: [1, 7],
            deepLink: true,
            webhookUrl: 'https://secret.example/hook',
          } as never,
        })}
      />,
    );
    const map = fieldMap();
    expect(Object.keys(map)).toEqual(['报表种类', '周期', '生成计划', '投递', '创建时间']);
    expect(map['报表种类']).toBe('AI 费用');
    expect(map['周期']).toBe('周报');
    expect(map['生成计划']).toContain('每周一 09:00');
    expect(map['生成计划']).toContain('0 9 * * 1');
    expect(map['投递']).toBe('渠道A、渠道B · 附深链');
    const text = screen.getByTestId('output-detail-fields').textContent ?? '';
    expect(text).not.toContain('https://');
    expect(text).not.toContain('webhook');
    expect(text).not.toContain('secret');
    expect(text).not.toContain('1,7');
    expect(text).not.toContain('channelIds');
  });
});

describe('产物详情定义列表：报表投递', () => {
  it('报表投递：deepLink=false 显示不附深链；无渠道只保存不推送', () => {
    const first = renderWithProviders(
      <OutputDetailFields
        detail={detail({
          type: 'report',
          definition: { reportKind: 'traffic', period: 'day' },
          channelNames: ['邮件'],
          delivery: { channelIds: [2], deepLink: false },
        })}
      />,
    );
    expect(fieldMap()['投递']).toBe('邮件 · 不附深链');
    first.unmount();
    renderWithProviders(
      <OutputDetailFields
        detail={detail({
          type: 'report',
          definition: { reportKind: 'health', period: 'month' },
          channelNames: [],
          delivery: { channelIds: [2], deepLink: true },
        })}
      />,
    );
    expect(fieldMap()['投递']).toBe('只保存，不推送');
  });
});

describe('产物详情定义列表：复盘关联事件存在', () => {
  it('渲染链接：href 只带编号、可访问名、390 命中区、无 warn', () => {
    renderWithProviders(
      <OutputDetailFields
        detail={detail({
          type: 'postmortem',
          definition: { sourceEventId: 5 },
          sourceEventLabel: '关联事件存在',
        })}
      />,
    );
    const existing = fieldMap();
    expect(Object.keys(existing)).toEqual(['关联事件', '创建时间']);
    expect(existing['关联事件']).toContain('事件 #5');
    expect(existing['关联事件']).toContain('关联事件存在');
    const link = screen.getByTestId('output-event-link');
    expect(link).toHaveTextContent('事件 #5');
    expect(link).toHaveAttribute('href', '#/monitor/services?event=5');
    expect(link).toHaveAttribute('aria-label', '查看状态页事件 #5');
    expect(link.className).toContain('max-lg:min-h-[var(--tap-min)]');
    expect(screen.getByTestId('output-detail-fields').querySelector('.text-warn')).toBeNull();
  });
});

describe('产物详情定义列表：复盘关联事件悬空与未关联', () => {
  it('悬空：保持 warn 文字且不渲染链接', () => {
    renderWithProviders(
      <OutputDetailFields
        detail={detail({
          type: 'postmortem',
          definition: { sourceEventId: 6 },
          sourceEventLabel: '关联事件不存在',
        })}
      />,
    );
    const dangling = fieldMap()['关联事件'];
    expect(dangling).toContain('事件 #6');
    expect(dangling).toContain('关联事件不存在');
    expect(dangling).toContain('可能超出保留期或被清理');
    expect(screen.queryByTestId('output-event-link')).toBeNull();
    const warnNodes = screen.getByTestId('output-detail-fields').querySelectorAll('.text-warn');
    expect(warnNodes.length).toBeGreaterThan(0);
  });
});

describe('产物详情定义列表：关联事件边缘', () => {
  it('未关联与非法编号：未关联事件、无链接（1e21 视为未关联）', () => {
    const first = renderWithProviders(
      <OutputDetailFields
        detail={detail({
          type: 'postmortem',
          definition: { sourceEventId: 1e21 },
          sourceEventLabel: null,
        })}
      />,
    );
    expect(screen.queryByTestId('output-event-link')).toBeNull();
    expect(fieldMap()['关联事件']).toBe('未关联事件');
    first.unmount();
    renderWithProviders(
      <OutputDetailFields
        detail={detail({ type: 'postmortem', definition: {}, sourceEventLabel: null })}
      />,
    );
    expect(fieldMap()['关联事件']).toBe('未关联事件');
    expect(screen.queryByTestId('output-event-link')).toBeNull();
  });

  it('非正向 label 不渲染链接；label=null 仅有文本事件编号', () => {
    renderWithProviders(
      <OutputDetailFields
        detail={detail({
          type: 'postmortem',
          definition: { sourceEventId: 5 },
          sourceEventLabel: null,
        })}
      />,
    );
    expect(screen.queryByTestId('output-event-link')).toBeNull();
    expect(fieldMap()['关联事件']).toContain('事件 #5');
  });
});

describe('产物详情定义列表：畸形防御', () => {
  it('definition / delivery 缺失或畸形不抛错', () => {
    const first = renderWithProviders(
      <OutputDetailFields
        detail={detail({ type: 'widget', definition: {} as never, delivery: {} as never })}
      />,
    );
    expect(fieldMap()).toMatchObject({
      指标: '—',
      时间窗口: '近 24 小时',
      展示方式: '—',
      单位: '无',
    });
    first.unmount();
    renderWithProviders(
      <OutputDetailFields
        detail={detail({
          type: 'report',
          definition: null as never,
          delivery: null as never,
          channelNames: [],
        })}
      />,
    );
    expect(fieldMap()).toMatchObject({
      报表种类: '—',
      周期: '—',
      生成计划: '—',
      投递: '只保存，不推送',
    });
  });
});

describe('内容分区（OutputContentSection）', () => {
  it('报表有 content：最近报告、Markdown 标题/列表/表格与导出按钮', () => {
    const content = '# 报告标题\n\n- 条目一\n\n| 名称 | 数值 |\n| --- | --- |\n| A | 1 |';
    renderWithProviders(
      <OutputContentSection
        detail={detail({
          id: 11,
          title: '周报名',
          type: 'report',
          content,
          lastGeneratedAt: NOW - 12 * HOUR,
        })}
        schedulerEnabled={true}
      />,
    );
    const heading = screen.getByRole('heading', { level: 3 });
    expect(heading.textContent).toMatch(/^最近报告 · /);
    expect(heading).toHaveAttribute('title', '2026/12/27 21:05');
    expect(screen.getByText('报告标题')).toBeInTheDocument();
    expect(screen.getByText('条目一').closest('li')).not.toBeNull();
    const table = screen.getByRole('table');
    expect(within(table).getByText('名称')).toBeInTheDocument();
    expect(within(table).getByText('A')).toBeInTheDocument();
    const exportButton = screen.getByRole('button', { name: '导出报表「周报名」' });
    expect(exportButton).toHaveAttribute('data-testid', 'output-export');
  });

  it('报表空 content：尚未生成报告 + 三种原因、无导出按钮', () => {
    const check = (enabled: boolean, schedulerEnabled: boolean | null, reason: string): void => {
      const rendered = renderWithProviders(
        <OutputContentSection
          detail={detail({ type: 'report', enabled, content: null })}
          schedulerEnabled={schedulerEnabled}
        />,
      );
      const empty = screen.getByTestId('output-report-empty');
      expect(empty).toHaveTextContent('尚未生成报告');
      expect(empty).toHaveTextContent(reason);
      expect(screen.queryByTestId('output-export')).toBeNull();
      rendered.unmount();
    };
    check(false, true, '产出停用中');
    check(true, false, '自动运行未开启');
    check(true, true, '到达计划时间后自动生成');
    check(true, null, '到达计划时间后自动生成');
  });
});

describe('内容分区：复盘正文与草稿切换', () => {
  it('复盘默认正文、切取证草稿显示标识条、两段各自导出', async () => {
    renderWithProviders(
      <OutputContentSection
        detail={detail({
          id: 12,
          title: '网关复盘',
          type: 'postmortem',
          definition: { markdown: '# 正文标题\n\n正文段落', sourceEventId: 5 } as never,
          content: '## 草稿标题\n\n草稿描述',
          updatedAt: NOW - DAY,
          lastGeneratedAt: NOW - HOUR,
        })}
        schedulerEnabled={true}
      />,
    );
    const tabs = screen.getByRole('tablist', { name: '复盘内容' });
    expect(tabs).toBeInTheDocument();
    const bodyTab = within(tabs).getByRole('tab', { name: '正文' });
    const draftTab = within(tabs).getByRole('tab', { name: '取证草稿' });
    expect(bodyTab).toHaveAttribute('aria-selected', 'true');
    expect(draftTab).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByText('正文标题')).toBeInTheDocument();
    expect(screen.queryByText('草稿描述')).toBeNull();
    expect(screen.queryByTestId('output-draft-banner')).toBeNull();
    expect(screen.getByRole('button', { name: '导出复盘正文「网关复盘」' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '导出复盘取证草稿「网关复盘」' })).toBeNull();
    const user = userEvent.setup();
    await user.click(draftTab);
    expect(draftTab).toHaveAttribute('aria-selected', 'true');
    const banner = await screen.findByTestId('output-draft-banner');
    expect(banner).toHaveTextContent('草稿由系统按取证记录生成，仅供编辑参考 · 生成于 ');
    expect(within(banner).getByText('取证草稿')).toBeInTheDocument();
    expect(await screen.findByText('草稿标题')).toBeInTheDocument();
    expect(screen.getByText('草稿描述')).toBeInTheDocument();
    expect(screen.queryByText('正文标题')).toBeNull();
    expect(
      screen.getByRole('button', { name: '导出复盘取证草稿「网关复盘」' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '导出复盘正文「网关复盘」' })).toBeNull();
  });
});

describe('内容分区：复盘空态', () => {
  it('复盘正文为空显示还没有正文，草稿存在时仍有草稿导出', async () => {
    renderWithProviders(
      <OutputContentSection
        detail={detail({
          type: 'postmortem',
          definition: {} as never,
          content: '草稿内容',
          lastGeneratedAt: NOW,
        })}
        schedulerEnabled={true}
      />,
    );
    expect(screen.getByTestId('output-body-empty')).toHaveTextContent('还没有正文');
    expect(screen.getByText('在对话中描述即可补充')).toBeInTheDocument();
    expect(screen.queryByTestId('output-export')).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: '取证草稿' }));
    expect(await screen.findByText('草稿内容')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /导出复盘取证草稿「/ })).toBeInTheDocument();
  });
});

describe('内容分区：复盘草稿空态', () => {
  it('复盘草稿为空：草稿尚未生成 + 四种原因、无导出', async () => {
    const cases: Array<{
      enabled: boolean;
      definition: Record<string, unknown>;
      schedulerEnabled: boolean | null;
      reason: string;
    }> = [
      {
        enabled: false,
        definition: { sourceEventId: 5 },
        schedulerEnabled: true,
        reason: '产出停用中',
      },
      {
        enabled: true,
        definition: { sourceEventId: 5 },
        schedulerEnabled: false,
        reason: '自动运行未开启',
      },
      { enabled: true, definition: {}, schedulerEnabled: true, reason: '未关联状态页事件' },
      {
        enabled: true,
        definition: { sourceEventId: 5 },
        schedulerEnabled: true,
        reason: '关联事件恢复后自动生成',
      },
    ];
    for (const item of cases) {
      const rendered = renderWithProviders(
        <OutputContentSection
          detail={detail({
            type: 'postmortem',
            enabled: item.enabled,
            definition: item.definition as never,
            content: null,
          })}
          schedulerEnabled={item.schedulerEnabled}
        />,
      );
      const user = userEvent.setup();
      await user.click(screen.getByRole('tab', { name: '取证草稿' }));
      const empty = await screen.findByTestId('output-draft-empty');
      expect(empty).toHaveTextContent('草稿尚未生成');
      expect(empty).toHaveTextContent(item.reason);
      expect(screen.queryByTestId('output-export')).toBeNull();
      rendered.unmount();
    }
  });
});

describe('正文渲染降级（OutputContentText）', () => {
  it('总长超 20000：整段纯文本保留换行并显示提示', () => {
    const content = `# 标题\n\n- 项一\n\n${'行'.repeat(20001)}`;
    expect(content.length).toBeGreaterThan(20_000);
    renderWithProviders(<OutputContentText content={content} />);
    expect(screen.getByTestId('output-text-degraded')).toHaveTextContent('内容较长，以纯文本显示');
    const plain = screen.getByTestId('output-text-plain');
    expect(plain.textContent).toBe(content);
    expect(plain.className).toContain('whitespace-pre-wrap');
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('单行超 4000：整段纯文本降级', () => {
    const content = `# 标题\n\n${'a'.repeat(4001)}`;
    expect(content.length).toBeLessThan(20_000);
    renderWithProviders(<OutputContentText content={content} />);
    expect(screen.getByTestId('output-text-degraded')).toBeInTheDocument();
    const plain = screen.getByTestId('output-text-plain');
    expect(plain.textContent).toBe(content);
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('≤20000 且无超长行：正常渲染 Markdown 结构', () => {
    const content = '# 标题\n\n- 项一\n- 项二\n\n| A | B |\n| --- | --- |\n| 1 | 2 |';
    renderWithProviders(<OutputContentText content={content} />);
    expect(screen.queryByTestId('output-text-degraded')).toBeNull();
    expect(screen.getByText('标题')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByRole('table')).toBeInTheDocument();
  });

  it('20000 码点与 4000 单行边界不触发降级', () => {
    const content = [
      'a'.repeat(4000),
      'b'.repeat(4000),
      'c'.repeat(4000),
      'd'.repeat(4000),
      'e'.repeat(3996),
    ].join('\n');
    expect(content.length).toBe(20_000);
    renderWithProviders(<OutputContentText content={content} />);
    expect(screen.queryByTestId('output-text-degraded')).toBeNull();
    expect(screen.queryByTestId('output-text-plain')).toBeNull();
  });

  it('20,000 字内节点数超限：ModelText 显示降级提示且纯文本含原文', () => {
    const content = Array.from({ length: 1300 }, () => '- a').join('\n');
    expect(content.length).toBeLessThan(20_000);
    renderWithProviders(<OutputContentText content={content} />);
    const hint = screen.getByTestId('output-text-degraded');
    expect(hint).toHaveTextContent('内容较长，以纯文本显示');
    expect(hint.parentElement?.textContent).toContain('- a\n- a');
    expect(screen.queryByRole('list')).toBeNull();
  });
});

function renderDrawer(
  detailData: OutputDetail,
  callbacks: {
    onEditInChat?: (item: OutputDetail) => void;
    announce?: (text: string, urgent?: boolean) => void;
  } = {},
): ReturnType<typeof renderWithProviders> {
  outputGetMock.mockResolvedValueOnce({ data: detailData });
  return renderWithProviders(
    <OutputDetailDrawer
      outputId={detailData.id}
      open
      onOpenChange={vi.fn()}
      schedulerEnabled={true}
      deepLink={false}
      onEditInChat={callbacks.onEditInChat ?? vi.fn()}
      announce={callbacks.announce ?? vi.fn()}
    />,
  );
}

describe('产出详情抽屉：标题与底栏', () => {
  it('标题按类型 + 状态芯片（启用 / 停用）', async () => {
    const cases: Array<{ item: OutputDetail; heading: string; chip: string }> = [
      {
        item: detail({ id: 1, title: '看板甲', type: 'widget', enabled: true }),
        heading: '看板组件「看板甲」',
        chip: '启用',
      },
      {
        item: detail({ id: 2, title: '报表乙', type: 'report', enabled: false, content: null }),
        heading: '报表订阅「报表乙」',
        chip: '停用',
      },
      {
        item: detail({ id: 3, title: '复盘丙', type: 'postmortem', enabled: true }),
        heading: '事故复盘「复盘丙」',
        chip: '启用',
      },
    ];
    for (const entry of cases) {
      const rendered = renderDrawer(entry.item);
      await waitFor(() =>
        expect(screen.getByRole('heading', { level: 2 }).textContent).toContain(entry.heading),
      );
      expect(screen.getByTestId('status-chip')).toHaveTextContent(entry.chip);
      rendered.unmount();
    }
  });

  it('底栏只读提示 + 在对话中修改回调，且抽屉内零写入口', async () => {
    const onEditInChat = vi.fn();
    renderDrawer(detail({ id: 4, title: '周报', type: 'report', content: null }), { onEditInChat });
    await screen.findByText('详情只读；修改请在对话中描述');
    const editButton = screen.getByTestId('output-edit-in-chat');
    expect(editButton).toHaveTextContent('在对话中修改');
    expect(
      document.querySelectorAll('input, textarea, select, [contenteditable="true"]'),
    ).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /保存|删除|立即生成/ })).toBeNull();
    fireEvent.click(editButton);
    expect(onEditInChat).toHaveBeenCalledTimes(1);
    expect(onEditInChat.mock.calls[0][0]).toMatchObject({ id: 4, title: '周报' });
  });
});

describe('产出详情抽屉：错误与加载态', () => {
  it('404 显示产出不存在且无底栏', async () => {
    outputGetMock.mockRejectedValueOnce(new ApiError({ message: 'not found', status: 404 }));
    renderWithProviders(
      <OutputDetailDrawer
        outputId={99}
        open
        onOpenChange={vi.fn()}
        schedulerEnabled={true}
        deepLink={false}
        onEditInChat={vi.fn()}
        announce={vi.fn()}
      />,
    );
    const notFound = await screen.findByTestId('output-not-found');
    expect(notFound).toHaveTextContent('产出不存在');
    expect(notFound).toHaveTextContent('可能已被删除');
    expect(screen.queryByTestId('output-edit-in-chat')).toBeNull();
    expect(screen.queryByText('详情只读；修改请在对话中描述')).toBeNull();
  });

  it('失败显示产出读取失败 + 重试恢复且无底栏', async () => {
    outputGetMock
      .mockRejectedValueOnce(new ApiError({ message: 'boom', status: 500 }))
      .mockResolvedValueOnce({
        data: detail({ id: 5, title: '恢复报表', type: 'report', content: null }),
      });
    renderWithProviders(
      <OutputDetailDrawer
        outputId={5}
        open
        onOpenChange={vi.fn()}
        schedulerEnabled={true}
        deepLink={false}
        onEditInChat={vi.fn()}
        announce={vi.fn()}
      />,
    );
    const error = await screen.findByTestId('output-detail-error');
    expect(error).toHaveTextContent('产出读取失败');
    expect(screen.queryByTestId('output-edit-in-chat')).toBeNull();
    fireEvent.click(within(error).getByRole('button', { name: '重试' }));
    expect(await screen.findByText('详情只读；修改请在对话中描述')).toBeInTheDocument();
    expect(screen.getByTestId('output-edit-in-chat')).toBeInTheDocument();
    await waitFor(() => expect(outputGetMock).toHaveBeenCalledTimes(2));
  });
});

describe('产出详情抽屉：加载态', () => {
  it('加载态显示定义列表骨架且无底栏', async () => {
    outputGetMock.mockImplementation(() => new Promise(() => {}));
    renderWithProviders(
      <OutputDetailDrawer
        outputId={6}
        open
        onOpenChange={vi.fn()}
        schedulerEnabled={true}
        deepLink={false}
        onEditInChat={vi.fn()}
        announce={vi.fn()}
      />,
    );
    const skeleton = await screen.findByTestId('output-detail-skeleton');
    expect(skeleton).toHaveAttribute('role', 'status');
    expect(skeleton).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByTestId('output-edit-in-chat')).toBeNull();
  });
});
