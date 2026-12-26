/**
 * 工作台返工单测（批次 4 返工）：
 * M-4 澄清候选剥零宽/双向控制字符（点选入输入框前「所见即所发」）；
 * M-5 连接数超限降级轮询真实请求运行详情、终态/401/卸载清除定时器；
 * R7 流式正文渲染节流（useThrottledText）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { ApiError } from '@/lib/errors';

vi.mock('@/lib/api/event-stream', () => ({
  attachRunStream: vi.fn(),
}));
vi.mock('@/lib/api/ai-workbench', () => ({
  aiWorkbenchApi: { runDetail: vi.fn(), runStop: vi.fn() },
  aiWorkbenchConfigApi: {},
}));

import { attachRunStream } from '@/lib/api/event-stream';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import { readCandidates, stripCandidateChars } from './timeline-group';
import { DEGRADED_POLL_MS, useWorkbenchStream } from './use-workbench-stream';
import { STREAM_RENDER_THROTTLE_MS, useThrottledText } from './timeline-messages';

const attachMock = attachRunStream as unknown as ReturnType<typeof vi.fn>;
const runDetailMock = aiWorkbenchApi.runDetail as unknown as ReturnType<typeof vi.fn>;

type StreamHandlers = {
  onStreamLimit(): void;
  onFrame(frames: never[]): void;
  onCursorExpired(): void;
};
let captured: StreamHandlers | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  captured = null;
  attachMock.mockImplementation((_runId: number, handlers: StreamHandlers) => {
    captured = handlers;
    return { reconnect: () => {}, stop: () => {}, dispose: () => {} };
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('M-4 澄清候选控制字符剥离', () => {
  it('stripCandidateChars 剥 C0/零宽/双向/C1 控制字符', () => {
    expect(stripCandidateChars('聚\u200b合\u202e一\u2066号\u0007')).toBe('聚合一号');
    expect(stripCandidateChars('正\u0085常')).toBe('正常');
  });
  it('批次6：剥全 Cc+Cf 类别（软连字符/词连接符/BOM/行间注解/语言标签字符）', () => {
    expect(stripCandidateChars('聚\u00AD合\u2060乙')).toBe('聚合乙');
    expect(stripCandidateChars('聚\uFEFF合\uFFF9丙')).toBe('聚合丙');
    expect(stripCandidateChars('聚\u{E0001}合\u{E0020}\u{E0064}\u{E006F}\u{E007F}丁')).toBe(
      '聚合丁',
    );
    // 纯不可见字符剥离后为空（readCandidates 会丢弃该候选）。
    expect(stripCandidateChars('\u{E0020}\u{E007F}')).toBe('');
  });
  it('readCandidates 对剥离后为空的候选丢弃，非空名称已净', () => {
    const meta = {
      open: true,
      candidates: [
        { id: 'a', name: '\u200b\u202e' },
        { id: 'b', name: '聚合\u200b一号', type: 'aggregate' },
      ],
    };
    const list = readCandidates(meta);
    expect(list.length).toBe(1);
    expect(list[0].name).toBe('聚合一号');
  });
});

function setupDegraded(status: 'running' | 'completed' = 'running') {
  const reload = vi.fn();
  const rendered = renderHook(() =>
    useWorkbenchStream({
      activeRun: { id: 9, status: 'running' } as never,
      reload,
      onProposalCreated: () => {},
      announce: () => {},
    }),
  );
  runDetailMock.mockResolvedValue({ data: { status } });
  return { reload, rendered };
}

describe('M-5 连接数超限降级轮询', () => {
  it('每 5 秒真实请求 runDetail；终态即停并 reload', async () => {
    vi.useFakeTimers();
    const { reload, rendered } = setupDegraded('completed');
    act(() => captured?.onStreamLimit());
    expect(runDetailMock).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEGRADED_POLL_MS);
    });
    expect(runDetailMock).toHaveBeenCalledTimes(1);
    expect(runDetailMock).toHaveBeenCalledWith(9);
    expect(reload).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEGRADED_POLL_MS * 3);
    });
    expect(runDetailMock).toHaveBeenCalledTimes(1);
    rendered.unmount();
  });

  it('卸载后定时器清除、零残留请求', async () => {
    vi.useFakeTimers();
    const { rendered } = setupDegraded('running');
    act(() => captured?.onStreamLimit());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEGRADED_POLL_MS);
    });
    expect(runDetailMock).toHaveBeenCalledTimes(1);
    rendered.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEGRADED_POLL_MS * 3);
    });
    expect(runDetailMock).toHaveBeenCalledTimes(1);
  });

  it('401 停止轮询（统一出口已触发全局登录失效）', async () => {
    vi.useFakeTimers();
    const { rendered } = setupDegraded();
    runDetailMock.mockRejectedValue(
      new ApiError({ message: '登录失效', status: 401, code: 'unauthorized' }),
    );
    act(() => captured?.onStreamLimit());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEGRADED_POLL_MS);
    });
    expect(runDetailMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEGRADED_POLL_MS * 3);
    });
    expect(runDetailMock).toHaveBeenCalledTimes(1);
    rendered.unmount();
  });
});

describe('复验 ② 提案事件驱动待审批刷新', () => {
  it('proposal.created 帧触发 onProposalCreated（计数即时刷新）；run.done 只 reload', () => {
    const reload = vi.fn();
    const onProposalCreated = vi.fn();
    renderHook(() =>
      useWorkbenchStream({
        activeRun: { id: 9, status: 'running' } as never,
        reload,
        onProposalCreated,
        announce: () => {},
      }),
    );
    const frame = (type: string) => ({ seq: 1, type, at: 1, data: {} }) as never;
    act(() => captured?.onFrame([frame('proposal.created')] as never[]));
    expect(onProposalCreated).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
    act(() => captured?.onFrame([frame('run.done')] as never[]));
    expect(onProposalCreated).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(2);
  });
});

describe('R7 流式渲染节流', () => {
  it('useThrottledText 首值立即用；100ms 窗口内连续更新合并取最新', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ text }: { text: string }) => useThrottledText(text),
      {
        initialProps: { text: 'a' },
      },
    );
    expect(result.current).toBe('a');
    rerender({ text: 'ab' });
    rerender({ text: 'abc' });
    expect(result.current).toBe('a');
    act(() => {
      vi.advanceTimersByTime(STREAM_RENDER_THROTTLE_MS);
    });
    expect(result.current).toBe('abc');
  });
});
