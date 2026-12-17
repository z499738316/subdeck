import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigationType } from 'react-router-dom';
import { renderWithProviders } from '@/test/utils';
import { makeSamplingConfig, makeSamplingPage, makeSamplingSample } from './logs-fixtures';
import { AiSamplingTab } from './ai-sampling-tab';

const apiMocks = vi.hoisted(() => ({
  samplingConfig: vi.fn(),
  samplingSamples: vi.fn(),
  samplingUpdate: vi.fn(),
  samplingClear: vi.fn(),
}));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

function LocationProbe() {
  const location = useLocation();
  const navigationType = useNavigationType();
  return (
    <div>
      <output data-testid="location">{location.search}</output>
      <output data-testid="nav-type">{navigationType}</output>
    </div>
  );
}

function pageWithTotals(retained: number, filtered: number, items = Math.min(2, filtered)) {
  const page = makeSamplingPage(items);
  return {
    ...page,
    pagination: {
      page: 1,
      pageSize: 50,
      total: filtered,
      totalPages: Math.max(1, Math.ceil(filtered / 50)),
      hasMore: false,
    },
    meta: { ...(page.meta as Record<string, unknown>), total: retained },
  };
}

function renderTab(route = '/logs?tab=sampling') {
  return renderWithProviders(
    <>
      <LocationProbe />
      <AiSamplingTab />
    </>,
    { route },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.samplingConfig.mockResolvedValue(makeSamplingConfig());
  apiMocks.samplingSamples.mockResolvedValue(makeSamplingPage(0));
  apiMocks.samplingUpdate.mockResolvedValue(makeSamplingConfig({ enabled: true }));
  apiMocks.samplingClear.mockResolvedValue({ data: { deleted: 2 } });
});

describe('采样默认与权限', () => {
  it('默认关闭：字段禁用、空态说明、保留数值', async () => {
    renderTab();
    expect(await screen.findByText('采样未开启，不会记录请求摘要')).toBeInTheDocument();
    await screen.findByTestId('sampling-config');
    const ratio = screen.getByLabelText('采样比例');
    expect(ratio).toBeDisabled();
    expect(ratio).toHaveValue(10);
    expect(screen.getByLabelText('每小时上限')).toBeDisabled();
    expect(screen.getByLabelText('保留期')).toBeDisabled();
    expect(screen.queryByTestId('ai-sampling-table')).not.toBeInTheDocument();
  });

  it('403 显示管理员会话限制，不显示通用错误', async () => {
    apiMocks.samplingConfig.mockRejectedValueOnce({ status: 403, message: 'forbidden' });
    renderTab();
    expect(await screen.findByText('采样仅限管理员会话')).toBeInTheDocument();
    expect(screen.queryByText('采样配置读取失败')).not.toBeInTheDocument();
  });
});

describe('采样配置', () => {
  it('开关即时保存，不等待数值表单', async () => {
    const user = userEvent.setup();
    apiMocks.samplingConfig
      .mockResolvedValueOnce(makeSamplingConfig())
      .mockResolvedValue(makeSamplingConfig({ enabled: true }));
    renderTab();
    const toggle = await screen.findByRole('switch', { name: '记录请求摘要' });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await waitFor(() =>
      expect(apiMocks.samplingUpdate).toHaveBeenCalledWith({
        enabled: true,
        ratioPercent: 10,
        maxPerHour: 100,
        retentionHours: 24,
      }),
    );
    await waitFor(() => expect(screen.getByRole('switch', { name: '记录请求摘要' })).toBeChecked());
    expect(toastMocks.success).not.toHaveBeenCalled();
  });

  it('非法比例就地报错并阻断保存', async () => {
    const user = userEvent.setup();
    apiMocks.samplingConfig.mockResolvedValue(makeSamplingConfig({ enabled: true }));
    apiMocks.samplingSamples.mockResolvedValue(makeSamplingPage(0));
    renderTab();
    await screen.findByTestId('sampling-config');
    const ratio = await screen.findByLabelText('采样比例');
    await user.clear(ratio);
    await user.type(ratio, '0');
    expect(await screen.findByText('比例最小 1%；关闭采样请使用开关')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(apiMocks.samplingUpdate).not.toHaveBeenCalled();
  });
});

describe('采样详情 · 响应类型映射', () => {
  const cases: [unknown, string][] = [
    ['json', 'JSON'],
    ['sse', 'SSE'],
    ['binary', '二进制'],
    ['', '—'],
    [null, '—'],
    ['custom-type', 'custom-type'],
  ];

  it.each(cases)('responseType=%s 显示 %s', async (value, expected) => {
    const user = userEvent.setup();
    apiMocks.samplingConfig.mockResolvedValue(makeSamplingConfig({ enabled: true }));
    apiMocks.samplingSamples.mockResolvedValue(
      makeSamplingPage(1, {
        data: [
          makeSamplingSample({
            id: 1,
            requestId: 'req-type-1',
            responseType: value,
          }),
        ],
      }),
    );
    renderTab();
    const buttons = await screen.findAllByRole('button', { name: /查看采样/ });
    await user.click(buttons[0]);
    const sheet = await screen.findByTestId('sheet-sampling-sample');
    const labels = Array.from(sheet.querySelectorAll('dt')).map((node) => node.textContent);
    const index = labels.indexOf('响应类型');
    expect(index).toBeGreaterThanOrEqual(0);
    expect(sheet.querySelectorAll('dd')[index]?.textContent).toBe(expected);
  });
});

describe('采样列表、筛选、详情与清空', () => {
  it('开启后展示样本，筛选写 URL，详情可跳转访问日志', async () => {
    const user = userEvent.setup();
    apiMocks.samplingConfig.mockResolvedValue(makeSamplingConfig({ enabled: true }));
    apiMocks.samplingSamples.mockResolvedValue(makeSamplingPage(1));
    renderTab();
    expect(await screen.findByTestId('ai-sampling-table')).toBeInTheDocument();
    expect((await screen.findAllByText('聚合 A')).length).toBeGreaterThan(0);

    await user.click(screen.getByRole('button', { name: '1 小时' }));
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toContain('sampleRange=1h'),
    );
    await waitFor(() =>
      expect(apiMocks.samplingSamples).toHaveBeenCalledWith(
        expect.objectContaining({ range: '1h', page: 1 }),
        expect.anything(),
      ),
    );
    expect(screen.getByTestId('location').textContent).toContain('sampleRange=1h');

    await user.click(screen.getAllByRole('button', { name: /查看采样/ })[0]);
    expect(await screen.findByText('采样详情')).toBeInTheDocument();
    expect(screen.getByText('req-sample-1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '查看访问日志' }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('tab=access'));
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toContain('accessQ=req-sample-1'),
    );
    expect(screen.getByTestId('location').textContent).toContain('accessQ=req-sample-1');
    expect(screen.getByTestId('location').textContent).toContain('fromSample=1');
    expect(screen.getByTestId('location').textContent).toContain('openAttribution=1');
  });

  it('关闭但有历史时默认折叠，展开后显示只读列表', async () => {
    const user = userEvent.setup();
    apiMocks.samplingSamples.mockResolvedValue(makeSamplingPage(2));
    renderTab();
    const expand = await screen.findByRole('button', { name: '查看保留期内样本（2）' });
    expect(screen.queryByTestId('ai-sampling-table')).not.toBeInTheDocument();
    await user.click(expand);
    expect(await screen.findByTestId('ai-sampling-table')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '收起历史样本' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('清空需二次确认并写审计（由服务端）', async () => {
    const user = userEvent.setup();
    apiMocks.samplingConfig.mockResolvedValue(makeSamplingConfig({ enabled: true }));
    apiMocks.samplingSamples.mockResolvedValue(makeSamplingPage(2));
    renderTab();
    await user.click(await screen.findByRole('button', { name: '清空采样数据' }));
    expect(await screen.findByText('清空采样数据？')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '清空' }));
    await waitFor(() => expect(apiMocks.samplingClear).toHaveBeenCalledTimes(1));
    expect(toastMocks.success).toHaveBeenCalledWith('采样数据清空', '已删除 2 条采样记录');
  });
});

describe('F11 采样关闭 · 展开与筛选栏', () => {
  it('展开后显示完整筛选栏、只读提示与筛选结果数，收起/再展开恢复', async () => {
    const user = userEvent.setup();
    apiMocks.samplingSamples.mockResolvedValue(pageWithTotals(5, 2, 2));
    renderTab('/logs?tab=sampling&sampleRange=6h&samplePage=2&sampleQ=req&sampleResult=failed');
    const expand = await screen.findByRole('button', { name: '查看保留期内样本（5）' });
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    expect(expand).toHaveAttribute('aria-controls', 'sampling-history');
    expect(screen.queryByTestId('ai-sampling-table')).not.toBeInTheDocument();

    await user.click(expand);
    expect(await screen.findByTestId('ai-sampling-table')).toBeInTheDocument();
    expect(screen.getByText('保留期内历史样本，只读；按保留期清理。')).toBeInTheDocument();
    for (const label of ['1 小时', '6 小时', '24 小时', '72 小时', '全部时间']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
    for (const label of ['聚合', '模型', '结果', '错误类别']) {
      expect(screen.getByRole('combobox', { name: label })).toBeInTheDocument();
    }
    expect(screen.getByRole('searchbox', { name: '搜索请求 ID' })).toHaveValue('req');
    expect(screen.getByRole('button', { name: '清除筛选（3）' })).toBeInTheDocument();
    expect(screen.getByText('结果 2 条')).toBeInTheDocument();
    expect(screen.getByText(/当前样本 5 条/)).toBeInTheDocument();
    expect(screen.queryByText('结果 5 条')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '6 小时' })).toHaveAttribute('aria-pressed', 'true');
    expect(apiMocks.samplingUpdate).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '收起历史样本' }));
    expect(screen.queryByTestId('ai-sampling-table')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '查看保留期内样本（5）' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await user.click(screen.getByRole('button', { name: '查看保留期内样本（5）' }));
    expect(await screen.findByTestId('ai-sampling-table')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '6 小时' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('F11 采样关闭 · 范围写 URL', () => {
  it('切换范围写 sampleRange、请求对应 range 并回第 1 页，显示保留期提示', async () => {
    const user = userEvent.setup();
    apiMocks.samplingSamples.mockResolvedValue(pageWithTotals(4, 4, 2));
    renderTab('/logs?tab=sampling&sampleRange=1h&samplePage=2');
    await user.click(await screen.findByRole('button', { name: '查看保留期内样本（4）' }));
    await waitFor(() =>
      expect(apiMocks.samplingSamples).toHaveBeenCalledWith(
        expect.objectContaining({ range: '1h', page: 2 }),
        expect.anything(),
      ),
    );

    await user.click(screen.getByRole('button', { name: '72 小时' }));
    await waitFor(() =>
      expect(apiMocks.samplingSamples).toHaveBeenLastCalledWith(
        expect.objectContaining({ range: '72h', page: 1 }),
        expect.anything(),
      ),
    );
    expect(screen.getByTestId('location').textContent).toContain('sampleRange=72h');
    expect(screen.getByTestId('location').textContent).not.toContain('samplePage=2');
    expect(screen.getByText('保留期 24 小时；该范围只含仍在保留期内的样本。')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '全部时间' }));
    await waitFor(() =>
      expect(apiMocks.samplingSamples).toHaveBeenLastCalledWith(
        expect.objectContaining({ range: 'all', page: 1 }),
        expect.anything(),
      ),
    );
    expect(screen.getByTestId('location').textContent).toContain('sampleRange=all');
    expect(screen.getByText('「全部保留」指保留期内的全部样本。')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '24 小时' }));
    await waitFor(() =>
      expect(apiMocks.samplingSamples).toHaveBeenLastCalledWith(
        expect.objectContaining({ range: '24h', page: 1 }),
        expect.anything(),
      ),
    );
    expect(screen.getByTestId('location').textContent).not.toContain('sampleRange=');
    expect(apiMocks.samplingUpdate).not.toHaveBeenCalled();
  });
});

describe('F11 采样关闭 · 清除与搜索', () => {
  it('清除筛选清空 sample* 与 samplePage 并回第 1 页', async () => {
    const user = userEvent.setup();
    apiMocks.samplingSamples.mockResolvedValue(pageWithTotals(5, 2, 2));
    renderTab('/logs?tab=sampling&sampleRange=6h&sampleQ=req&sampleResult=failed&samplePage=2');
    await user.click(await screen.findByRole('button', { name: '查看保留期内样本（5）' }));
    expect(await screen.findByTestId('ai-sampling-table')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '清除筛选（3）' }));

    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).not.toContain('sampleRange');
      expect(search).not.toContain('sampleQ');
      expect(search).not.toContain('sampleResult');
      expect(search).not.toContain('samplePage');
    });
    await waitFor(() =>
      expect(apiMocks.samplingSamples).toHaveBeenLastCalledWith(
        expect.objectContaining({ range: '24h', page: 1 }),
        expect.anything(),
      ),
    );
    expect(apiMocks.samplingUpdate).not.toHaveBeenCalled();
  });

  it('搜索请求 ID 写入 sampleQ 并回第 1 页', async () => {
    const user = userEvent.setup();
    apiMocks.samplingSamples.mockResolvedValue(pageWithTotals(3, 3, 2));
    renderTab('/logs?tab=sampling&samplePage=2');
    await user.click(await screen.findByRole('button', { name: '查看保留期内样本（3）' }));
    await screen.findByTestId('ai-sampling-table');
    await user.type(screen.getByRole('searchbox', { name: '搜索请求 ID' }), 'req-2');
    await waitFor(
      () => {
        const search = screen.getByTestId('location').textContent || '';
        expect(search).toContain('sampleQ=req-2');
        expect(search).not.toContain('samplePage=2');
      },
      { timeout: 3000 },
    );
    await waitFor(() =>
      expect(apiMocks.samplingSamples).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: 'req-2', page: 1 }),
        expect.anything(),
      ),
    );
  });
});

describe('F11 采样关闭 · 空态与加载', () => {
  it('三类空态：关闭无历史、筛选无匹配、开启无记录', async () => {
    const user = userEvent.setup();
    const closed = renderTab('/logs?tab=sampling');
    expect(await screen.findByText('采样未开启，不会记录请求摘要')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /查看保留期内样本/ })).not.toBeInTheDocument();
    closed.unmount();

    apiMocks.samplingSamples.mockResolvedValue(pageWithTotals(5, 0, 0));
    const noMatch = renderTab('/logs?tab=sampling&sampleQ=none');
    await user.click(await screen.findByRole('button', { name: '查看保留期内样本（5）' }));
    expect(
      (await screen.findAllByText('没有匹配的采样记录，调整时间范围或筛选条件。')).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText('结果 0 条')).toBeInTheDocument();
    noMatch.unmount();

    apiMocks.samplingConfig.mockResolvedValue(makeSamplingConfig({ enabled: true }));
    apiMocks.samplingSamples.mockResolvedValue(pageWithTotals(0, 0, 0));
    renderTab('/logs?tab=sampling');
    expect(
      (await screen.findAllByText('还没有采样记录，等下一次 AI 请求后再看。')).length,
    ).toBeGreaterThan(0);
  });

  it('开启态加载显示骨架，失败保留筛选并可重试', async () => {
    const user = userEvent.setup();
    apiMocks.samplingConfig.mockResolvedValue(makeSamplingConfig({ enabled: true }));
    apiMocks.samplingSamples.mockImplementationOnce(() => new Promise(() => {}));
    const loading = renderTab('/logs?tab=sampling');
    expect(await screen.findByRole('button', { name: '1 小时' })).toBeInTheDocument();
    expect(screen.getAllByTestId('mobile-skeleton-card').length).toBeGreaterThan(0);
    loading.unmount();

    apiMocks.samplingConfig.mockResolvedValue(makeSamplingConfig());
    apiMocks.samplingSamples
      .mockResolvedValueOnce(pageWithTotals(3, 3, 2))
      .mockRejectedValueOnce(new Error('采样接口不可用'))
      .mockResolvedValueOnce(pageWithTotals(3, 3, 2));
    renderTab('/logs?tab=sampling');
    await user.click(await screen.findByRole('button', { name: '查看保留期内样本（3）' }));
    expect(await screen.findByTestId('ai-sampling-table')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '6 小时' }));
    expect((await screen.findAllByText('采样接口不可用')).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: '6 小时' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getAllByRole('button', { name: /重试/ })[0]);
    await waitFor(() => expect(screen.queryByText('采样接口不可用')).not.toBeInTheDocument());
    expect(screen.getAllByText('聚合 A').length).toBeGreaterThan(0);
  });
});

describe('F11 采样关闭 · 开关切换', () => {
  it('开关 off→on 显示列表并重置展开，on→off 恢复折叠且保留 URL 筛选', async () => {
    const user = userEvent.setup();
    let enabled = false;
    apiMocks.samplingConfig.mockImplementation(() =>
      Promise.resolve(makeSamplingConfig({ enabled })),
    );
    apiMocks.samplingUpdate.mockImplementation((body: { enabled: boolean }) => {
      enabled = body.enabled;
      return Promise.resolve(makeSamplingConfig({ enabled }));
    });
    apiMocks.samplingSamples.mockResolvedValue(pageWithTotals(3, 3, 2));
    renderTab('/logs?tab=sampling&sampleRange=6h');
    await user.click(await screen.findByRole('button', { name: '查看保留期内样本（3）' }));
    expect(await screen.findByTestId('ai-sampling-table')).toBeInTheDocument();
    expect(screen.getByText('保留期内历史样本，只读；按保留期清理。')).toBeInTheDocument();

    await user.click(screen.getByRole('switch', { name: '记录请求摘要' }));
    await waitFor(() =>
      expect(screen.queryByText('采样未开启，不会记录请求摘要')).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '6 小时' })).toHaveAttribute(
        'aria-pressed',
        'true',
      ),
    );
    expect(screen.queryByText('保留期内历史样本，只读；按保留期清理。')).not.toBeInTheDocument();
    expect(screen.getByTestId('location').textContent).toContain('sampleRange=6h');

    await user.click(screen.getByRole('switch', { name: '记录请求摘要' }));
    expect(
      await screen.findByRole('button', { name: '查看保留期内样本（3）' }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('ai-sampling-table')).not.toBeInTheDocument();
    expect(screen.getByTestId('location').textContent).toContain('sampleRange=6h');
    await waitFor(() =>
      expect(apiMocks.samplingSamples).toHaveBeenLastCalledWith(
        expect.objectContaining({ range: '6h' }),
        expect.anything(),
      ),
    );
  });
});

describe('F11 采样关闭 · 展开加载', () => {
  it('展开后切换范围加载中显示骨架且保留只读提示与筛选栏', async () => {
    const user = userEvent.setup();
    apiMocks.samplingSamples
      .mockResolvedValueOnce(pageWithTotals(3, 3, 2))
      .mockImplementationOnce(() => new Promise(() => {}));
    renderTab('/logs?tab=sampling');
    await user.click(await screen.findByRole('button', { name: '查看保留期内样本（3）' }));
    await screen.findByTestId('ai-sampling-table');
    await user.click(screen.getByRole('button', { name: '6 小时' }));
    expect(await screen.findByRole('button', { name: '6 小时' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await waitFor(() =>
      expect(screen.getAllByTestId('mobile-skeleton-card').length).toBeGreaterThan(0),
    );
    expect(screen.getByText('保留期内历史样本，只读；按保留期清理。')).toBeInTheDocument();
    expect(screen.queryByText(/没有匹配的采样记录/)).not.toBeInTheDocument();
    expect(apiMocks.samplingUpdate).not.toHaveBeenCalled();
  });
});

describe('F12 AI 采样 · 共享 range 清理', () => {
  it('清理共享 range 与 page，保留 sampleRange 并按其请求，提示一次', async () => {
    apiMocks.samplingConfig.mockResolvedValue(makeSamplingConfig({ enabled: true }));
    apiMocks.samplingSamples.mockResolvedValue(makeSamplingPage(1));
    renderTab('/logs?tab=sampling&range=90d&page=3&sampleRange=6h&sampleQ=req');

    await waitFor(() =>
      expect(apiMocks.samplingSamples).toHaveBeenCalledWith(
        expect.objectContaining({ range: '6h', q: 'req', page: 1 }),
        expect.anything(),
      ),
    );
    expect(apiMocks.samplingSamples).not.toHaveBeenCalledWith(
      expect.objectContaining({ range: '90d' }),
      expect.anything(),
    );
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).not.toContain('range=90d');
      expect(search).not.toContain('page=3');
      expect(search).toContain('sampleRange=6h');
      expect(search).toContain('sampleQ=req');
      expect(search).toContain('tab=sampling');
    });
    expect(toastMocks.info).toHaveBeenCalledTimes(1);
    expect(toastMocks.info).toHaveBeenCalledWith('AI 采样使用独立的采样范围');
    expect(screen.getByTestId('nav-type').textContent).toBe('REPLACE');
  });
});

describe('F12 AI 采样 · 非法 sampleRange 清理', () => {
  it('非法 sampleRange 回落 24h 并 replace 清理，不触发采样范围提示', async () => {
    renderTab('/logs?tab=sampling&sampleRange=90d&sampleQ=req');

    await waitFor(() =>
      expect(apiMocks.samplingSamples).toHaveBeenCalledWith(
        expect.objectContaining({ range: '24h', q: 'req', page: 1 }),
        expect.anything(),
      ),
    );
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).not.toContain('sampleRange');
      expect(search).toContain('sampleQ=req');
      expect(search).toContain('tab=sampling');
    });
    expect(toastMocks.info).not.toHaveBeenCalled();
    expect(screen.getByTestId('nav-type').textContent).toBe('REPLACE');
  });

  it('共享 range 与非法 sampleRange 同时存在时单次清理并只提示采样文案', async () => {
    renderTab('/logs?tab=sampling&range=7d&sampleRange=90d&sampleQ=req');

    await waitFor(() =>
      expect(apiMocks.samplingSamples).toHaveBeenCalledWith(
        expect.objectContaining({ range: '24h', q: 'req' }),
        expect.anything(),
      ),
    );
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).not.toContain('range=');
      expect(search).not.toContain('sampleRange');
      expect(search).toContain('sampleQ=req');
    });
    expect(toastMocks.info).toHaveBeenCalledTimes(1);
    expect(toastMocks.info).toHaveBeenCalledWith('AI 采样使用独立的采样范围');
  });
});

describe('采样跳转访问日志归因', () => {
  it('写入 openAttribution=1 并清理归因筛选与旧参数，保留 range 映射', async () => {
    const user = userEvent.setup();
    apiMocks.samplingConfig.mockResolvedValue(makeSamplingConfig({ enabled: true }));
    apiMocks.samplingSamples.mockResolvedValue(makeSamplingPage(1));
    renderTab(
      '/logs?tab=sampling&sampleRange=72h&errorCategory=upstream_auth&retried=1&failover=1&accessKey=2&combo=x&stream=1&page=3',
    );
    expect(await screen.findByTestId('ai-sampling-table')).toBeInTheDocument();
    const buttons = await screen.findAllByRole('button', { name: /查看采样/ });
    await user.click(buttons[0]);
    expect(await screen.findByText('采样详情')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '查看访问日志' }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('tab=access'));
    const search = screen.getByTestId('location').textContent || '';
    expect(search).toContain('accessQ=req-sample-1');
    expect(search).toContain('fromSample=1');
    expect(search).toContain('openAttribution=1');
    expect(search).toContain('range=7d');
    for (const key of [
      'errorCategory=',
      'retried=',
      'failover=',
      'accessKey=',
      'combo=',
      'stream=',
      'page=',
    ]) {
      expect(search).not.toContain(key);
    }
  });

  it('采样旧错误类别按统一错误类别语义展示', async () => {
    apiMocks.samplingConfig.mockResolvedValue(makeSamplingConfig({ enabled: true }));
    apiMocks.samplingSamples.mockResolvedValue(
      makeSamplingPage(0, {
        data: [makeSamplingSample({ id: 1, errorCategory: 'upstream_auth_address' })],
        pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
      }),
    );
    renderTab();
    expect(await screen.findByTestId('ai-sampling-table')).toBeInTheDocument();
    expect(await screen.findAllByText('上游鉴权失败（401/403）')).not.toHaveLength(0);
    expect(screen.queryByText('上游认证或地址错误')).not.toBeInTheDocument();
  });
});
