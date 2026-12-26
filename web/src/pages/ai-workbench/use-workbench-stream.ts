/**
 * 运行事件流接线 hook（批次 4 收尾拆分，02-ui §5.4）：对进行中的运行附着流；
 * 提案产生/运行完成触发数据重取；游标失配整段重取；连接数超限降级 5 秒轮询。
 * 拆分自 ai-workbench-page.tsx（只挪结构，不改行为）。
 */
import * as React from 'react';
import type { StreamFrame } from '@/lib/api/event-stream';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import { ApiError } from '@/lib/errors';
import type { AiWorkbenchRunView } from '@/lib/contracts/generated';
import { useRunStream } from './use-run-stream';
import type { RunStreamState } from './use-run-stream';

export interface WorkbenchStreamOptions {
  activeRun: AiWorkbenchRunView | null;
  /** 事件入队/游标失配后的整段重取。 */
  reload(): void;
  /** proposal.created 事件到达（复验轮 ②）：待审批计数即时刷新（事件驱动，60s 轮询兜底）。 */
  onProposalCreated(): void;
  /** 需要播报的常规事件文本。 */
  announce(text: string, urgent: boolean): void;
}

/** 降级轮询间隔（02-ui §5.4：连接数超限后每 5 秒取一次运行详情直到终态）。 */
export const DEGRADED_POLL_MS = 5_000;

interface DegradedPollDeps {
  stopDegraded(): void;
  setDegraded(handle: ReturnType<typeof setInterval> | null): void;
  reload(): void;
}

/**
 * 降级轮询单次实现（返工 M-5）：真实请求运行详情；终态即停并整段重取；401/403 停止
 * （统一出口已触发全局登录失效）。句柄由调用方 ref 保存，卸载/切换/终态三处清除。
 */
function pollRunDetailOnce(runId: number, deps: DegradedPollDeps): void {
  void aiWorkbenchApi
    .runDetail(runId)
    .then((response) => {
      if (response.data.status !== 'running') {
        deps.stopDegraded();
        deps.reload();
      }
    })
    .catch((error: unknown) => {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        deps.stopDegraded();
      }
    });
}

export function useWorkbenchStream(
  options: WorkbenchStreamOptions,
): RunStreamState & { reconnect(): void; stop(): void } {
  const { activeRun, reload, announce } = options;
  const reloadRef = React.useRef(reload);
  reloadRef.current = reload;
  const proposalCreatedRef = React.useRef(options.onProposalCreated);
  proposalCreatedRef.current = options.onProposalCreated;
  const degradedRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const stopDegraded = React.useCallback(() => {
    if (degradedRef.current !== null) {
      clearInterval(degradedRef.current);
      degradedRef.current = null;
    }
  }, []);
  const stream = useRunStream({
    runId: activeRun?.id ?? null,
    onFrames(frames: StreamFrame[]) {
      void frames;
      const hasProposal = frames.some((frame) => frame.type === 'proposal.created');
      if (hasProposal) proposalCreatedRef.current();
      if (hasProposal || frames.some((frame) => frame.type === 'run.done')) reload();
    },
    onCursorExpired() {
      reload();
    },
    onStreamLimit() {
      // 返工 M-5：降级轮询真实请求运行详情；终态即停并整段重取；401/403 停止（统一出口
      // 已触发全局登录失效）；句柄入 ref，由卸载/切换/终态三处清除，不泄漏定时器。
      stopDegraded();
      const runId = activeRun?.id;
      if (runId === undefined) return;
      degradedRef.current = setInterval(() => {
        pollRunDetailOnce(runId, {
          stopDegraded,
          setDegraded: (h) => (degradedRef.current = h),
          reload: () => reloadRef.current(),
        });
      }, DEGRADED_POLL_MS);
    },
    onAnnounce: announce,
  });
  const activeRunId = activeRun?.id ?? null;
  const activeRunStatus = activeRun?.status ?? null;
  React.useEffect(() => {
    // 切换运行 / 运行进入终态 / 卸载：清降级定时器（零残留）。
    if (activeRunId === null || activeRunStatus !== 'running') stopDegraded();
    return stopDegraded;
  }, [activeRunId, activeRunStatus, stopDegraded]);
  const stop = React.useCallback(() => {
    if (activeRun === null) return;
    void aiWorkbenchApi.runStop(activeRun.id);
  }, [activeRun]);
  return { ...stream, stop };
}
