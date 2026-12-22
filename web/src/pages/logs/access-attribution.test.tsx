import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { ApiError } from '@/lib/errors';
import { formatCost, formatDateTime } from '@/lib/format';
import { AccessLogDetail } from './access-log-detail';
import { parseAccessPage, type AccessLog } from './log-model';
import {
  makeAccessLog,
  makeAccessPage,
  makeAiAccessLog,
  makeAttribution,
  makeAttributionAttempt,
  makeAttributionCandidate,
  makeAttributionFinal,
  makeAttributionLegacy,
  makeAttributionRequest,
  makeAttributionTruncated,
} from './logs-fixtures';
import {
  attemptBadges,
  attributionCostText,
  finalStepText,
  maskedAccessKeyLabel,
  parseAccessLogAttribution,
  tokenSummary,
  upstreamKeyText,
} from './attribution-model';
import {
  attemptErrorCategoryLabel,
  errorCategoryLabel,
  samplingErrorDisplayLabel,
  skipReasonLabel,
} from './attribution-labels';

const apiMocks = vi.hoisted(() => ({ accessLogAttribution: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: apiMocks }));

function toLog(raw: Record<string, unknown>): AccessLog {
  const page = parseAccessPage(makeAccessPage({ items: [raw] }) as never);
  return page.items[0];
}

function makeAiLog(overrides: Record<string, unknown> = {}): AccessLog {
  return toLog(makeAiAccessLog({ targetName: '诊断聚合', slug: 'diag-ai', ...overrides }));
}

function makePlainLog(overrides: Record<string, unknown> = {}): AccessLog {
  return toLog(makeAccessLog({ targetName: '诊断订阅', slug: 'diag-sub', ...overrides }));
}

function renderDetail(log: AccessLog) {
  return renderWithProviders(<AccessLogDetail log={log} onOpenChange={() => {}} />);
}

function rowMap(root: HTMLElement): Record<string, string> {
  const dts = Array.from(root.querySelectorAll('dt'));
  const dds = Array.from(root.querySelectorAll('dd'));
  return Object.fromEntries(
    dts.map((dt, index) => [dt.textContent || '', dds[index]?.textContent || '']),
  );
}

function group(section: HTMLElement, title: string | RegExp): HTMLElement {
  const heading = within(section).getByRole('heading', { level: 3, name: title });
  return heading.closest('section') as HTMLElement;
}

function richRequest() {
  return makeAttributionRequest({
    requestId: 'req-attr-1',
    at: '2026-12-08T04:00:00.000Z',
    aggregateName: 'AI 聚合',
    aggregateSlug: 'demo-ai',
    clientModel: 'gpt-4o-mini',
    protocol: 'anthropic',
    endpointType: 'count_tokens',
    isStream: true,
    accessKeyId: 7,
    accessKeyName: '主密钥',
    accessKeyMask: '****abcd',
    status: 429,
    errorCategory: 'upstream_rate_limited',
    durationMs: 320,
    responseType: 'sse',
    inputTokens: 120,
    outputTokens: 80,
    cacheReadTokens: 30,
    cacheWriteTokens: 10,
    cost: 0.5,
    costUnknown: 0,
  });
}

function richCandidates() {
  return [
    makeAttributionCandidate({ index: 1, mode: 'primary_backup', attemptIndexes: [1, 2] }),
    makeAttributionCandidate({
      index: 2,
      resourceName: '备用渠道',
      resourceSlug: 'backup-channel',
      mode: 'regular',
      priority: 10,
      weight: 20,
      attempted: false,
      skipReason: 'no_key',
      attemptIndexes: [],
    }),
    makeAttributionCandidate({
      index: 3,
      resourceName: '主备二线',
      resourceSlug: 'secondary',
      mode: 'primary_backup',
      attemptIndexes: [3],
    }),
  ];
}

function richAttempts() {
  return [
    makeAttributionAttempt({
      index: 1,
      candidateIndex: 1,
      result: 'success',
      upstreamStatus: 200,
      errorCategory: 'none',
      durationMs: 120,
    }),
    makeAttributionAttempt({
      index: 2,
      candidateIndex: 1,
      result: 'failed',
      upstreamStatus: 429,
      errorCategory: 'upstream_rate_limited',
      durationMs: 80,
      retry: true,
      streamError: true,
      upstreamKeyOrdinal: 2,
      upstreamKeyId: 13,
      upstreamKeyName: '备密钥',
      upstreamKeyPrefix: '****bbbb',
    }),
    makeAttributionAttempt({
      index: 3,
      candidateIndex: 3,
      resourceName: '主备二线',
      resourceSlug: 'secondary',
      result: 'interrupted',
      upstreamStatus: 0,
      errorCategory: 'client_abort',
      durationMs: 60,
      failover: true,
      upstreamKeyOrdinal: 0,
      upstreamKeyId: null,
      upstreamKeyName: '',
      upstreamKeyPrefix: '',
    }),
  ];
}

function richFinal() {
  return makeAttributionFinal({
    clientStatus: 502,
    errorCategory: 'upstream_unavailable',
    finalCandidateIndex: 3,
    finalAttemptIndex: 3,
    finalResourceName: '主备二线',
    finalResourceSlug: 'secondary',
    finalModel: 'gpt-4o',
    finalUpstreamModel: 'gpt-4o-up',
    finalEndpointType: 'chat',
    finalUpstreamKeyOrdinal: 2,
    finalUpstreamKeyId: 13,
    finalUpstreamKeyName: '备密钥',
    finalUpstreamKeyPrefix: '****bbbb',
    candidatesTotal: 3,
    attemptsTotal: 3,
    retryCount: 1,
    failoverCount: 1,
    streamError: true,
    responseType: 'sse',
  });
}

function richAttribution() {
  return makeAttribution({
    request: richRequest(),
    candidates: richCandidates(),
    attempts: richAttempts(),
    final: richFinal(),
    candidatesTotal: 3,
    attemptsTotal: 3,
  });
}

async function openRichDetail() {
  apiMocks.accessLogAttribution.mockResolvedValueOnce(richAttribution());
  renderDetail(makeAiLog({ id: 120 }));
  const sheet = await screen.findByTestId('sheet-access-log');
  const section = await within(sheet).findByTestId('attribution-section');
  await within(section).findByRole('heading', { level: 3, name: '请求摘要' });
  return { sheet, section };
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.accessLogAttribution.mockResolvedValue(makeAttribution());
});

describe('归因区块加载 · 非 AI 与骨架', () => {
  it('非 AI 日志不请求归因也不显示区块', async () => {
    renderDetail(makePlainLog({ id: 10 }));
    const sheet = await screen.findByTestId('sheet-access-log');
    expect(within(sheet).getByText('诊断订阅 · diag-sub')).toBeInTheDocument();
    expect(within(sheet).queryByTestId('attribution-section')).not.toBeInTheDocument();
    expect(apiMocks.accessLogAttribution).not.toHaveBeenCalled();
  });

  it('AI 日志请求归因：加载显示 role=status 骨架后展示四段', async () => {
    let resolveAttribution: (value: unknown) => void = () => {};
    apiMocks.accessLogAttribution.mockImplementationOnce(
      () => new Promise((resolve) => (resolveAttribution = resolve)),
    );
    renderDetail(makeAiLog({ id: 102 }));
    const sheet = await screen.findByTestId('sheet-access-log');
    expect(within(sheet).getByRole('status', { name: '正在读取归因' })).toBeInTheDocument();
    await waitFor(() => expect(apiMocks.accessLogAttribution).toHaveBeenCalledWith(102));
    resolveAttribution(makeAttribution());
    expect(
      await within(sheet).findByRole('heading', { level: 3, name: '请求摘要' }),
    ).toBeInTheDocument();
  });
});

describe('归因区块加载 · 错误态', () => {
  it('错误显示归因读取失败并可重试', async () => {
    const user = userEvent.setup();
    apiMocks.accessLogAttribution
      .mockRejectedValueOnce(new ApiError({ message: '归因服务不可用', status: 500 }))
      .mockResolvedValueOnce(makeAttribution());
    renderDetail(makeAiLog({ id: 103 }));
    const sheet = await screen.findByTestId('sheet-access-log');
    const alert = await within(sheet).findByRole('alert');
    expect(alert).toHaveTextContent('归因读取失败');
    expect(alert).toHaveTextContent('归因服务不可用');
    await user.click(within(alert).getByRole('button', { name: '重试' }));
    expect(
      await within(sheet).findByRole('heading', { level: 3, name: '请求摘要' }),
    ).toBeInTheDocument();
    expect(apiMocks.accessLogAttribution).toHaveBeenCalledTimes(2);
  });

  it('404 显示专用文案且不提供重试，保留日志字段', async () => {
    apiMocks.accessLogAttribution.mockRejectedValueOnce(
      new ApiError({ message: '日志不存在', status: 404 }),
    );
    renderDetail(makeAiLog({ id: 104 }));
    const sheet = await screen.findByTestId('sheet-access-log');
    const alert = await within(sheet).findByRole('alert');
    expect(alert).toHaveTextContent('日志不存在或超过保留期');
    expect(alert).toHaveTextContent('请调整时间范围或刷新列表。');
    expect(within(alert).queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
    expect(within(sheet).getByRole('heading', { name: '日志字段' })).toBeInTheDocument();
    expect(within(sheet).getByText('诊断聚合 · diag-ai')).toBeInTheDocument();
  });

  it('422 按 errorMessage 展示并保留重试', async () => {
    apiMocks.accessLogAttribution.mockRejectedValueOnce(
      new ApiError({ message: '该日志不是 AI 请求', status: 422 }),
    );
    renderDetail(makeAiLog({ id: 105 }));
    const sheet = await screen.findByTestId('sheet-access-log');
    const alert = await within(sheet).findByRole('alert');
    expect(alert).toHaveTextContent('归因读取失败');
    expect(alert).toHaveTextContent('该日志不是 AI 请求');
    expect(within(alert).getByRole('button', { name: '重试' })).toBeInTheDocument();
  });
});

describe('归因区块加载 · 历史无轨迹', () => {
  it('历史无轨迹显示 legacy 空态且不显示候选/尝试空提示', async () => {
    apiMocks.accessLogAttribution.mockResolvedValueOnce(makeAttributionLegacy());
    renderDetail(makeAiLog({ id: 106 }));
    const sheet = await screen.findByTestId('sheet-access-log');
    const legacy = await within(sheet).findByTestId('attribution-legacy');
    expect(legacy).toHaveTextContent('历史日志无归因轨迹');
    expect(legacy).toHaveTextContent('该请求记录较早，没有候选与尝试数据；下方日志字段仍可查看。');
    expect(within(sheet).queryByText('没有候选记录：请求未进入候选路由。')).not.toBeInTheDocument();
    expect(within(sheet).getByText('诊断聚合 · diag-ai')).toBeInTheDocument();
  });

  it('非 legacy 原因使用无可用归因数据说明', async () => {
    apiMocks.accessLogAttribution.mockResolvedValueOnce(makeAttributionLegacy('unsupported'));
    renderDetail(makeAiLog({ id: 107 }));
    const sheet = await screen.findByTestId('sheet-access-log');
    const legacy = await within(sheet).findByTestId('attribution-legacy');
    expect(legacy).toHaveTextContent('没有可用的归因数据。');
  });
});

describe('归因四段 · 请求摘要与最终结果', () => {
  it('四段顺序、请求摘要与最终结果字段', async () => {
    const { sheet, section } = await openRichDetail();
    const headings = within(section)
      .getAllByRole('heading', { level: 3 })
      .map((node) => node.textContent);
    expect(headings).toEqual([
      '请求摘要',
      '最终结果',
      '候选列表（共 3 项）',
      '尝试时间线（共 3 次）',
    ]);

    const requestGroup = group(section, '请求摘要');
    const requestRows = rowMap(requestGroup);
    expect(requestRows['请求 ID']).toContain('req-attr-1');
    expect(within(requestGroup).getByRole('button', { name: '复制请求 ID' })).toBeInTheDocument();
    expect(requestRows['时间']).toBe(formatDateTime('2026-12-08T04:00:00.000Z'));
    expect(requestRows['聚合']).toBe('AI 聚合 · demo-ai');
    expect(requestRows['客户端模型']).toBe('gpt-4o-mini');
    expect(requestRows['协议']).toBe('Anthropic');
    expect(requestRows['端点类型']).toBe('Token 计数');
    expect(requestRows['传输方式']).toBe('流式');
    expect(requestRows['访问密钥']).toBe('主密钥 (#7) · ****abcd');
    expect(requestRows['结果']).toContain('429');
    expect(requestRows['结果']).toContain('上游限流（429）');
    expect(requestRows['总耗时']).toBe('320 ms');
    expect(requestRows['响应类型']).toBe('SSE');
    expect(requestRows['Token']).toBe('↓120 ↑80 · 缓存 读 30 / 写 10');
    expect(requestRows['费用']).toBe(formatCost(0.5));

    const finalRows = rowMap(group(section, '最终结果'));
    expect(finalRows['客户端状态']).toBe('502');
    expect(finalRows['错误类别']).toBe('上游不可用（5xx）');
    expect(finalRows['最终候选']).toBe('候选 #3 · 主备二线 · gpt-4o');
    expect(finalRows['最终尝试']).toBe('尝试 #3 · 主备二线 · gpt-4o');
    expect(finalRows['最终资源']).toBe('主备二线 · secondary');
    expect(finalRows['最终模型']).toBe('gpt-4o → gpt-4o-up');
    expect(finalRows['端点类型']).toBe('Chat Completions');
    expect(finalRows['最终上游密钥']).toBe('#2 · 备密钥 (#13) · ****bbbb');
    expect(finalRows['候选 / 尝试总数']).toBe('3 个候选 · 3 次尝试');
    expect(finalRows['重试 / 切换']).toBe('重试 1 次 · 切换 1 次');
    expect(finalRows['流式错误']).toBe('是');
    expect(finalRows['响应类型']).toBe('SSE');
    expect(finalRows['归因记录']).toBe('完整');
    expect(finalRows['中断阶段']).toBeUndefined();
    expect(within(sheet).getByRole('heading', { name: '日志字段' })).toBeInTheDocument();
  });
});

describe('归因四段 · 候选列表与尝试时间线', () => {
  it('候选列表按接口顺序展示徽标、跳过原因与明细', async () => {
    const { section } = await openRichDetail();
    const candidates = group(section, '候选列表（共 3 项）');
    const items = within(candidates).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('候选 #1');
    expect(items[0]).toHaveTextContent('主备');
    expect(items[0]).toHaveTextContent('尝试');
    expect(items[0]).toHaveTextContent('尝试 #1、#2');
    expect(items[1]).toHaveTextContent('常规');
    expect(items[1]).toHaveTextContent('跳过');
    expect(items[1]).toHaveTextContent('无可用密钥');
    expect(items[1]).toHaveTextContent('优先级 10 · 权重 20');
    expect(items[1]).toHaveTextContent('备用渠道 · backup-channel');

    const second = rowMap(items[1]);
    expect(second['类型']).toBe('chat');
  });

  it('尝试时间线徽标规则与明细字段', async () => {
    const { section } = await openRichDetail();
    const timeline = group(section, '尝试时间线（共 3 次）');
    const items = within(timeline).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('尝试 #1');
    expect(items[0]).toHaveTextContent('成功');
    expect(items[0]).not.toHaveTextContent('重试');
    expect(items[0]).not.toHaveTextContent('主备切换');
    expect(rowMap(items[0])['上游状态']).toBe('200');
    expect(rowMap(items[0])['错误类别']).toBe('无');
    expect(rowMap(items[0])['上游密钥']).toBe('#1 · 主密钥 (#12) · ****aaaa');
    expect(rowMap(items[0])['耗时']).toBe('120 ms');
    expect(rowMap(items[0])['结果']).toBe('成功');

    expect(items[1]).toHaveTextContent('失败');
    expect(items[1]).toHaveTextContent('重试');
    expect(items[1]).toHaveTextContent('流式错误');
    expect(rowMap(items[1])['错误类别']).toBe('上游限流（429）');
    expect(rowMap(items[1])['上游密钥']).toBe('#2 · 备密钥 (#13) · ****bbbb');

    expect(items[2]).toHaveTextContent('中断');
    expect(items[2]).toHaveTextContent('主备切换');
    expect(rowMap(items[2])['上游状态']).toBe('无响应');
    expect(rowMap(items[2])['上游密钥']).toBe('#0 · 无需鉴权');
    expect(rowMap(items[2])['错误类别']).toBe('客户端中断');
  });
});

describe('归因四段 · 常规模式 failover', () => {
  it('常规模式 failover 显示切换候选，首条尝试无重试/切换徽标', async () => {
    const candidates = [makeAttributionCandidate({ mode: 'regular', attemptIndexes: [1, 2] })];
    const attempts = [
      makeAttributionAttempt({
        index: 1,
        retry: true,
        failover: true,
        result: 'failed',
      }),
      makeAttributionAttempt({
        index: 2,
        candidateIndex: 1,
        retry: true,
        failover: true,
        result: 'success',
        upstreamStatus: 200,
        errorCategory: 'none',
      }),
    ];
    apiMocks.accessLogAttribution.mockResolvedValueOnce(
      makeAttribution({
        candidates,
        attempts,
        final: makeAttributionFinal({ candidatesTotal: 1, attemptsTotal: 2, finalAttemptIndex: 2 }),
        candidatesTotal: 1,
        attemptsTotal: 2,
      }),
    );
    renderDetail(makeAiLog({ id: 121 }));
    const sheet = await screen.findByTestId('sheet-access-log');
    const section = await within(sheet).findByTestId('attribution-section');
    const timeline = await waitFor(() => group(section, '尝试时间线（共 2 次）'));
    const items = within(timeline).getAllByRole('listitem');
    expect(items[0]).not.toHaveTextContent('重试');
    expect(items[0]).not.toHaveTextContent('切换候选');
    expect(items[1]).toHaveTextContent('重试');
    expect(items[1]).toHaveTextContent('切换候选');
    expect(items[1]).not.toHaveTextContent('主备切换');
  });
});

describe('归因四段 · 截断提示', () => {
  it('截断时顶部提示、标题显示前 X 且最终结果与总数保留', async () => {
    apiMocks.accessLogAttribution.mockResolvedValueOnce(makeAttributionTruncated());
    renderDetail(makeAiLog({ id: 130 }));
    const sheet = await screen.findByTestId('sheet-access-log');
    const section = await within(sheet).findByTestId('attribution-section');
    const note = await within(section).findByTestId('attribution-truncated');
    expect(note).toHaveTextContent('归因记录超出上限，只显示部分候选或尝试；最终结果与总数保留。');
    expect(note).toHaveTextContent('候选显示 2 / 共 5，尝试显示 2 / 共 4');
    expect(
      within(section).getByRole('heading', { level: 3, name: '候选列表（显示前 2 / 共 5 项）' }),
    ).toBeInTheDocument();
    expect(
      within(section).getByRole('heading', { level: 3, name: '尝试时间线（显示前 2 / 共 4 次）' }),
    ).toBeInTheDocument();
    const finalRows = rowMap(group(section, '最终结果'));
    expect(finalRows['候选 / 尝试总数']).toBe('5 个候选 · 4 次尝试');
    expect(finalRows['归因记录']).toBe('超出上限，显示部分');
  });
});

describe('归因四段 · 空态与中断阶段', () => {
  it('候选与尝试为空显示短提示，最终未进入候选/未触达上游', async () => {
    apiMocks.accessLogAttribution.mockResolvedValueOnce(
      makeAttribution({
        candidates: [],
        attempts: [],
        candidatesTotal: 0,
        attemptsTotal: 0,
        final: makeAttributionFinal({
          finalCandidateIndex: null,
          finalAttemptIndex: null,
          candidatesTotal: 0,
          attemptsTotal: 0,
        }),
      }),
    );
    renderDetail(makeAiLog({ id: 131 }));
    const sheet = await screen.findByTestId('sheet-access-log');
    const section = await within(sheet).findByTestId('attribution-section');
    expect(
      await within(section).findByText('没有候选记录：请求未进入候选路由。'),
    ).toBeInTheDocument();
    expect(
      within(section).getByText('没有上游尝试：请求在网关侧结束，未触达上游。'),
    ).toBeInTheDocument();
    const finalRows = rowMap(group(section, '最终结果'));
    expect(finalRows['最终候选']).toBe('未进入候选');
    expect(finalRows['最终尝试']).toBe('未触达上游');
  });

  it('499 中断阶段使用中文映射', async () => {
    apiMocks.accessLogAttribution.mockResolvedValueOnce(
      makeAttribution({
        final: makeAttributionFinal({
          clientStatus: 499,
          errorCategory: 'client_abort',
          abortStage: 'awaiting_upstream_headers',
        }),
      }),
    );
    renderDetail(makeAiLog({ id: 132 }));
    const sheet = await screen.findByTestId('sheet-access-log');
    const section = await within(sheet).findByTestId('attribution-section');
    const finalGroup = await waitFor(() => group(section, '最终结果'));
    expect(rowMap(finalGroup)['中断阶段']).toBe('等待上游响应头');
  });
});

describe('最终候选 / 最终尝试拼名称（AC-04）· 纯函数', () => {
  it('齐全拼接、缺失段省略不留悬空分隔符、全缺回退纯编号、空态文案', () => {
    expect(finalStepText('候选', 2, '未进入候选', '主渠道', 'gpt-4o')).toBe(
      '候选 #2 · 主渠道 · gpt-4o',
    );
    expect(finalStepText('尝试', 3, '未触达上游', '备用渠道', '')).toBe('尝试 #3 · 备用渠道');
    expect(finalStepText('候选', 2, '未进入候选', '', 'gpt-4o')).toBe('候选 #2 · gpt-4o');
    expect(finalStepText('候选', 2, '未进入候选', '', '')).toBe('候选 #2');
    expect(finalStepText('尝试', 3, '未触达上游', '', '')).toBe('尝试 #3');
    expect(finalStepText('候选', null, '未进入候选', '主渠道', 'gpt-4o')).toBe('未进入候选');
    expect(finalStepText('尝试', null, '未触达上游', '', '')).toBe('未触达上游');
  });
});

describe('最终候选 / 最终尝试拼名称（AC-04）· 渲染', () => {
  it('名称齐全拼「#N · 资源 · 对外模型」，资源只取名称不带 slug', async () => {
    apiMocks.accessLogAttribution.mockResolvedValueOnce(
      makeAttribution({
        final: makeAttributionFinal({ finalCandidateIndex: 2, finalAttemptIndex: 2 }),
      }),
    );
    renderDetail(makeAiLog({ id: 150 }));
    const sheet = await screen.findByTestId('sheet-access-log');
    const section = await within(sheet).findByTestId('attribution-section');
    const finalRows = rowMap(await waitFor(() => group(section, '最终结果')));
    expect(finalRows['最终候选']).toBe('候选 #2 · 主渠道 · gpt-4o-mini');
    expect(finalRows['最终尝试']).toBe('尝试 #2 · 主渠道 · gpt-4o-mini');
    expect(finalRows['最终候选']).not.toContain('main-channel');
  });

  it('全缺名称回退纯编号，无「—」占位与悬空「·」', async () => {
    apiMocks.accessLogAttribution.mockResolvedValueOnce(
      makeAttribution({
        final: makeAttributionFinal({
          finalCandidateIndex: 1,
          finalAttemptIndex: 1,
          finalResourceName: '',
          finalResourceSlug: '',
          finalModel: '',
        }),
      }),
    );
    renderDetail(makeAiLog({ id: 151 }));
    const sheet = await screen.findByTestId('sheet-access-log');
    const section = await within(sheet).findByTestId('attribution-section');
    const finalRows = rowMap(await waitFor(() => group(section, '最终结果')));
    expect(finalRows['最终候选']).toBe('候选 #1');
    expect(finalRows['最终尝试']).toBe('尝试 #1');
    expect(finalRows['最终候选']).not.toContain('—');
  });

  it('只缺资源名时只拼对外模型，段省略且无悬空「·」', async () => {
    apiMocks.accessLogAttribution.mockResolvedValueOnce(
      makeAttribution({
        final: makeAttributionFinal({
          finalCandidateIndex: 1,
          finalAttemptIndex: 1,
          finalResourceName: '',
          finalResourceSlug: '',
        }),
      }),
    );
    renderDetail(makeAiLog({ id: 152 }));
    const sheet = await screen.findByTestId('sheet-access-log');
    const section = await within(sheet).findByTestId('attribution-section');
    const finalRows = rowMap(await waitFor(() => group(section, '最终结果')));
    expect(finalRows['最终候选']).toBe('候选 #1 · gpt-4o-mini');
    expect(finalRows['最终尝试']).toBe('尝试 #1 · gpt-4o-mini');
    expect(finalRows['最终候选'].endsWith('·')).toBe(false);
    expect(finalRows['最终候选']).not.toContain('—');
  });
});

describe('归因脱敏', () => {
  it('未知字段与敏感串不出现在 DOM/title/aria-label', async () => {
    const sentinel = 'SENTINEL-ATTR-LEAK';
    apiMocks.accessLogAttribution.mockResolvedValueOnce(
      makeAttribution({
        detail: { authorization: `Bearer ${sentinel}`, body: sentinel },
        request: makeAttributionRequest({
          authorization: `Bearer ${sentinel}`,
          rawUrl: `https://user:${sentinel}@example.com/?token=${sentinel}`,
        }),
        candidates: [
          makeAttributionCandidate({
            rawHeaders: `Bearer ${sentinel}`,
            accessKeyPlain: `sk-${sentinel}`,
          }),
        ],
        attempts: [
          makeAttributionAttempt({
            authorization: `Bearer ${sentinel}`,
            rawErrorBody: sentinel,
          }),
        ],
        final: makeAttributionFinal({
          rawErrorBody: `Bearer ${sentinel}`,
          upstreamUrl: `https://user:${sentinel}@example.com`,
        }),
      }),
    );
    renderDetail(makeAiLog({ id: 140 }));
    const sheet = await screen.findByTestId('sheet-access-log');
    const section = await within(sheet).findByTestId('attribution-section');
    await within(section).findByRole('heading', { level: 3, name: '请求摘要' });
    expect(sheet.textContent || '').not.toContain(sentinel);
    expect(sheet.textContent || '').not.toContain('sk-should-never-render');
    for (const node of Array.from(sheet.querySelectorAll('[title], [aria-label]'))) {
      expect(node.getAttribute('title') || '').not.toContain(sentinel);
      expect(node.getAttribute('aria-label') || '').not.toContain(sentinel);
    }
  });
});

describe('归因解析与枚举标签', () => {
  it('解析缺失/坏数据回退默认且不抛错', () => {
    const empty = parseAccessLogAttribution({});
    expect(empty.available).toBe(false);
    expect(empty.request.requestId).toBe('');
    expect(empty.candidates).toEqual([]);
    expect(empty.attempts).toEqual([]);
    expect(empty.final.clientStatus).toBe(0);
    expect(empty.candidatesTotal).toBe(0);
    const bad = parseAccessLogAttribution({
      data: {
        available: true,
        candidates: [null, 'x', { index: 2 }],
        attempts: [{ index: 1 }],
        final: null,
        request: { requestId: 5 },
        truncated: 'yes',
      },
    });
    expect(bad.candidates).toHaveLength(1);
    expect(bad.candidates[0].index).toBe(2);
    expect(bad.candidates[0].resourceName).toBe('');
    expect(bad.attempts).toHaveLength(1);
    expect(bad.truncated).toBe(false);
    expect(bad.request.requestId).toBe('5');
  });

  it('枚举中文、未知回退与采样类别映射一致', () => {
    expect(errorCategoryLabel('upstream_auth')).toBe('上游鉴权失败（401/403）');
    expect(errorCategoryLabel('none')).toBe('无错误');
    expect(errorCategoryLabel('weird')).toBe('其他错误');
    expect(errorCategoryLabel('')).toBe('其他错误');
    expect(attemptErrorCategoryLabel('none')).toBe('无');
    expect(skipReasonLabel('no_endpoint')).toBe('无兼容端点');
    expect(skipReasonLabel('weird')).toBe('其他原因');
    expect(samplingErrorDisplayLabel('upstream_auth_address')).toBe('上游鉴权失败（401/403）');
    expect(samplingErrorDisplayLabel('upstream_rate_limited')).toBe('上游限流（429）');
  });
});

describe('归因徽标与格式化', () => {
  it('徽标规则：首条尝试无重试/切换，主备切换与切换候选区分', () => {
    expect(
      attemptBadges(
        { index: 1, retry: true, failover: true, streamError: false },
        'primary_backup',
        0,
      ),
    ).toEqual([]);
    expect(
      attemptBadges(
        { index: 2, retry: true, failover: true, streamError: false },
        'primary_backup',
        1,
      ),
    ).toEqual([
      { label: '重试', tone: 'info' },
      { label: '主备切换', tone: 'warn' },
    ]);
    expect(
      attemptBadges({ index: 3, retry: false, failover: true, streamError: false }, 'regular', 2),
    ).toEqual([{ label: '切换候选', tone: 'warn' }]);
    expect(
      attemptBadges({ index: 2, retry: false, failover: false, streamError: true }, 'regular', 1),
    ).toEqual([{ label: '流式错误', tone: 'warn' }]);
  });

  it('掩码、上游密钥、Token 与费用格式化', () => {
    expect(maskedAccessKeyLabel(7, '主密钥', '****abcd')).toBe('主密钥 (#7) · ****abcd');
    expect(maskedAccessKeyLabel(7, '主密钥', '')).toBe('主密钥 (#7)');
    expect(maskedAccessKeyLabel(null, '主密钥', '****abcd')).toBe('主密钥');
    expect(upstreamKeyText(0, 12, '主密钥', '****')).toBe('#0 · 无需鉴权');
    expect(upstreamKeyText(null, 12, '主密钥', '****')).toBe('—');
    expect(upstreamKeyText(2, 12, '主密钥', '****abcd')).toBe('#2 · 主密钥 (#12) · ****abcd');
    expect(upstreamKeyText(1, null, '', '')).toBe('#1');
    expect(tokenSummary(0, 0, 0, 0)).toBeNull();
    expect(tokenSummary(120, 80, 30, 10)).toBe('↓120 ↑80 · 缓存 读 30 / 写 10');
    expect(attributionCostText(null, 1)).toBe('费用未知');
    expect(attributionCostText(0.5, 0)).toBe('$0.50');
  });
});

describe('归因 UI · 响应式与脱敏边界', () => {
  it('390 纵向堆叠类/语义 token 齐全，候选与尝试保持接口顺序且不渲染内部脱敏标记', async () => {
    const { sheet, section } = await openRichDetail();
    expect(section.className).toContain('min-w-0');
    const timeline = section.querySelector('ol.relative');
    expect(timeline?.className).toContain('min-w-0');
    expect(timeline?.className).toContain('min-[720px]:border-l-2');
    const cards = Array.from(timeline?.querySelectorAll('li') || []);
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.every((card) => card.className.includes('min-w-0'))).toBe(true);
    expect(section.textContent || '').not.toContain('⟦••••⟧');
    expect(sheet.innerHTML).not.toContain('⟦••••⟧');
    expect(within(section).getByText('尝试 #1')).toBeInTheDocument();
    expect(within(section).getByText('尝试 #2')).toBeInTheDocument();
  });
});
