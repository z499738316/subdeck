import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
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
  return <output data-testid="location">{location.search}</output>;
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
