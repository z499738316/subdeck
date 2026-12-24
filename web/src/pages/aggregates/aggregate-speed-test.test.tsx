/*
 * 订阅节点测速分区 Vitest（02-ui §3.1 状态矩阵 + AC-04/AC-07/AC-12）。
 * 节点名按纯文本渲染；失败只显示类别文案，不显示地址/端口；文案不含「已」。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { AggregateSpeedtestViewResponse } from '@/lib/contracts/generated';
import { renderWithProviders } from '@/test/utils';
import { AggregateSpeedTestSection } from './aggregate-speed-test';
import { deriveSpeedtestState, failureText, formatLatency } from './aggregate-speed-test-model';

const apiMocks = vi.hoisted(() => ({
  speedtestView: vi.fn(),
  speedtestTrigger: vi.fn(),
  speedtestRetest: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));

const AGGREGATE = { id: 7, name: '演示订阅', kind: 'substore' } as never;

type Node = AggregateSpeedtestViewResponse['data']['nodes'][number];

function node(overrides: Partial<Node> = {}): Node {
  return {
    nodeName: '香港 01',
    protocol: 'ss',
    tcpOnly: true,
    duplicates: 1,
    latest: {
      nodeName: '香港 01',
      protocol: 'ss',
      layer: 'tcp',
      latencyMs: 86,
      ok: true,
      failure: '',
      measuredAt: '2026-12-24T06:03:00.000Z',
    },
    history: [],
    ...overrides,
  };
}

function view(
  overrides: Partial<AggregateSpeedtestViewResponse['data']> = {},
): AggregateSpeedtestViewResponse {
  return {
    data: {
      status: { running: false, jobId: null, done: 0, total: 0, startedAt: null },
      lastRunSeq: 1,
      lastMeasuredAt: '2026-12-24T06:03:00.000Z',
      availability: 'available',
      nodes: [node()],
      ...overrides,
    },
  };
}

function renderSection() {
  return renderWithProviders(<AggregateSpeedTestSection aggregate={AGGREGATE} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.speedtestTrigger.mockResolvedValue({ data: { jobId: 'st-1', total: 1 } });
  apiMocks.speedtestRetest.mockResolvedValue({ data: { started: true } });
});

describe('订阅节点测速分区：状态矩阵（02 §3.1）', () => {
  it('加载：骨架 3 行 + sr-only 状态，按钮禁用', () => {
    apiMocks.speedtestView.mockReturnValue(new Promise(() => undefined));
    renderSection();
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(status).toHaveTextContent('正在加载测速结果');
    expect(screen.getByTestId('speed-trigger')).toBeDisabled();
  });

  it('读取失败：InlineError 带原因与重试', async () => {
    apiMocks.speedtestView.mockRejectedValueOnce(new Error('网络异常'));
    renderSection();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('测速结果读取失败');
    expect(alert).toHaveTextContent('网络异常');
    expect(within(alert).getByRole('button', { name: /重试/ })).toBeInTheDocument();
  });

  it('空：可用但从未测速（节点全部未测）显示空态提示，文案不含「已」', async () => {
    apiMocks.speedtestView.mockResolvedValue(
      view({ nodes: [], lastMeasuredAt: null, lastRunSeq: 0 }),
    );
    renderSection();
    expect(await screen.findByText('暂无测速记录')).toBeInTheDocument();
    const section = screen.getByTestId('aggregate-speed-test');
    expect(section.textContent).not.toMatch(/已/);
  });

  it('不可用：订阅没有解析到代理节点时显示原因且不渲染测速按钮', async () => {
    apiMocks.speedtestView.mockResolvedValue(
      view({ nodes: [], lastMeasuredAt: null, lastRunSeq: 0, availability: 'no_nodes' }),
    );
    renderSection();
    expect(await screen.findByText('订阅没有解析到代理节点')).toBeInTheDocument();
    expect(screen.getByText('节点测速不可用')).toBeInTheDocument();
    // 02 §3.1：按钮禁用，原因通过 title/aria-description 给出。
    expect(screen.getByTestId('speed-trigger')).toBeDisabled();
    expect(screen.getByTestId('speed-trigger')).toHaveAttribute('title', '订阅没有解析到代理节点');
  });

  it('不可用：聚合从未成功生成内容时提示先生成一次', async () => {
    apiMocks.speedtestView.mockResolvedValue(
      view({ nodes: [], lastMeasuredAt: null, lastRunSeq: 0, availability: 'no_content' }),
    );
    renderSection();
    expect(await screen.findByText(/生成成功一次后可测速/)).toBeInTheDocument();
    expect(screen.getByTestId('speed-trigger')).toBeDisabled();
  });
});

describe('订阅节点测速分区：进行中/完成/触发/重测', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.speedtestTrigger.mockResolvedValue({ data: { jobId: 'st-1', total: 1 } });
    apiMocks.speedtestRetest.mockResolvedValue({ data: { started: true } });
  });

  it('进行中：按钮 loading 禁用，进度 done / total，行显示「测速中…」', async () => {
    apiMocks.speedtestView.mockResolvedValue(
      view({
        status: { running: true, jobId: 'st-9', done: 12, total: 40, startedAt: 1 },
        nodes: [node({ latest: null })],
      }),
    );
    renderSection();
    await waitFor(() =>
      expect(screen.getByTestId('aggregate-speed-test')).toHaveTextContent('12 / 40'),
    );
    expect(screen.getByTestId('speed-trigger')).toBeDisabled();
    expect(screen.getByTestId('speed-trigger')).toHaveTextContent('测速中');
    expect(screen.getByText('测速中…')).toBeInTheDocument();
    expect(screen.getByTestId('speed-retest')).toBeDisabled();
  });

  it('完成：元信息含最近测速时间与可用数；节点行显示延迟与「仅 TCP」', async () => {
    apiMocks.speedtestView.mockResolvedValue(view());
    renderSection();
    const section = await screen.findByTestId('aggregate-speed-test');
    await waitFor(() => expect(section).toHaveTextContent('可用 1 / 1'));
    expect(section).toHaveTextContent('86 ms');
    expect(within(section).getByText('仅 TCP')).toBeInTheDocument();
    expect(section.textContent).not.toMatch(/已/);
  });

  it('触发：点击测速调用接口并重新读取；接口拒绝时显示原因', async () => {
    apiMocks.speedtestView.mockResolvedValue(view());
    apiMocks.speedtestTrigger.mockRejectedValueOnce(new Error('测速进行中，稍后再试'));
    renderSection();
    await waitFor(() => expect(screen.getByTestId('speed-trigger')).not.toBeDisabled());
    fireEvent.click(screen.getByTestId('speed-trigger'));
    await waitFor(() => expect(apiMocks.speedtestTrigger).toHaveBeenCalledWith(7));
    expect(await screen.findByText('测速进行中，稍后再试')).toBeInTheDocument();
  });

  it('单节点重测：点击重测只调用该节点', async () => {
    apiMocks.speedtestView.mockResolvedValue(view());
    renderSection();
    await waitFor(() => expect(screen.getByTestId('speed-retest')).not.toBeDisabled());
    fireEvent.click(screen.getByTestId('speed-retest'));
    await waitFor(() => expect(apiMocks.speedtestRetest).toHaveBeenCalledWith(7, '香港 01'));
  });
});

describe('订阅节点测速分区：结果展示（AC-04/AC-07/AC-12）', () => {
  it('失败只显示类别文案，不显示原始错误、地址或端口', async () => {
    apiMocks.speedtestView.mockResolvedValue(
      view({
        nodes: [
          node({
            latest: {
              nodeName: 'x',
              protocol: 'ss',
              layer: 'tcp',
              latencyMs: null,
              ok: false,
              failure: 'timeout',
              measuredAt: '',
            },
          }),
        ],
      }),
    );
    renderSection();
    expect(await screen.findByText('超时')).toBeInTheDocument();
    const section = screen.getByTestId('aggregate-speed-test');
    expect(section.textContent).not.toMatch(/127\.0|:443|ECONN|ETIMEDOUT/);
  });

  it('节点名按纯文本渲染：含脚本片段不执行', async () => {
    apiMocks.speedtestView.mockResolvedValue(
      view({ nodes: [node({ nodeName: '<img src=x onerror=alert(1)>' })] }),
    );
    const spy = vi.spyOn(window, 'alert');
    renderSection();
    await screen.findByText('<img src=x onerror=alert(1)>');
    expect(spy).not.toHaveBeenCalled();
    expect(document.querySelector('img[src="x"]')).toBeNull();
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    spy.mockRestore();
  });
});

describe('订阅节点测速分区：展开历史与未测', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.speedtestTrigger.mockResolvedValue({ data: { jobId: 'st-1', total: 1 } });
    apiMocks.speedtestRetest.mockResolvedValue({ data: { started: true } });
  });

  it('展开显示最近记录（时间 · 类型 · 结果），最多 20 条；同名标注', async () => {
    const history = Array.from({ length: 25 }, (_, index) => ({
      nodeName: 'dup',
      protocol: 'http',
      layer: 'tcp' as const,
      latencyMs: index,
      ok: true,
      failure: '' as const,
      measuredAt: '2026-12-24T06:03:00.000Z',
    }));
    apiMocks.speedtestView.mockResolvedValue(
      view({ nodes: [node({ nodeName: 'dup', duplicates: 3, history })] }),
    );
    renderSection();
    await screen.findByText('dup');
    fireEvent.click(screen.getByTestId('speed-row'));
    const list = screen.getByTestId('speed-history');
    expect(within(list).getAllByRole('listitem')).toHaveLength(20);
    expect(screen.getByText(/同名 3 个/)).toBeInTheDocument();
  });

  it('未测节点显示「未测」', async () => {
    apiMocks.speedtestView.mockResolvedValue(
      view({ nodes: [node({ latest: null, history: [] })] }),
    );
    renderSection();
    expect(await screen.findByText('未测')).toBeInTheDocument();
  });
});

describe('测速模型纯函数', () => {
  it('状态推导顺序：loading → error → unavailable → running → empty → ready', () => {
    const idle = { isPending: false, isError: false };
    expect(deriveSpeedtestState({ isPending: true, isError: false }, 'available', true, 3)).toBe(
      'loading',
    );
    expect(deriveSpeedtestState({ isPending: false, isError: true }, 'available', false, 3)).toBe(
      'error',
    );
    expect(deriveSpeedtestState(idle, 'no_nodes', false, 3)).toBe('unavailable');
    expect(deriveSpeedtestState(idle, 'available', true, 3)).toBe('running');
    expect(deriveSpeedtestState(idle, 'available', false, 0)).toBe('empty');
    expect(deriveSpeedtestState(idle, 'available', false, 2)).toBe('ready');
  });

  it('失败类别文案与延迟格式', () => {
    // AC-04 第 6 条：全部失败类别文案不含「已」。
    for (const failure of [
      'blocked',
      'timeout',
      'refused',
      'reset',
      'dns',
      'tls',
      'proxy',
      'auth',
      'target',
      'invalid',
      'aborted',
      'other',
    ]) {
      expect(failureText(failure)).not.toMatch(/已/);
    }
    expect(failureText('blocked')).toBe('地址被阻止');
    expect(failureText('unknown-x')).toBe('探测失败');
    expect(formatLatency(86.4)).toBe('86 ms');
    expect(formatLatency(null)).toBe('—');
  });
});
