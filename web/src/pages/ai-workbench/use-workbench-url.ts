/**
 * 地址参数读写（批次 4，02-ui L5/§4.1/T22-04；批次 3 扩展 §8.1；Phase 3 批 3 加 output）：
 * conversation / run / trigger / proposal / output 为正整数，非法静默剔除；
 * 界面内主动打开抽屉不写地址；外部深链进入时保留、关闭目标视图用 replace 清参，
 * 全程不 push（手机返回键直接离开页面，无陷阱）。
 */
import * as React from 'react';
import { useSearchParams } from 'react-router-dom';

export interface WorkbenchUrlState {
  conversationId: number | null;
  runId: number | null;
  triggerId: number | null;
  proposalId: number | null;
  outputId: number | null;
}

function parsePositiveInt(value: string | null): number | null {
  if (value === null || !/^\d{1,12}$/.test(value)) return null;
  const parsed = Number(value);
  return parsed >= 1 ? parsed : null;
}

export function useWorkbenchUrl(): WorkbenchUrlState & {
  selectConversation(id: number | null): void;
  focusRun(runId: number | null): void;
  openTrigger(triggerId: number | null): void;
  focusProposal(proposalId: number | null): void;
  openOutput(outputId: number | null): void;
} {
  const [params, setParams] = useSearchParams();
  const conversationId = parsePositiveInt(params.get('conversation'));
  const runId = parsePositiveInt(params.get('run'));
  const triggerId = parsePositiveInt(params.get('trigger'));
  const proposalId = parsePositiveInt(params.get('proposal'));
  const outputId = parsePositiveInt(params.get('output'));
  const setParam = useParamSetter(setParams);
  const selectConversation = React.useCallback(
    (id: number | null) => setParam('conversation', id, ['run']),
    [setParam],
  );
  const focusRun = React.useCallback((id: number | null) => setParam('run', id), [setParam]);
  const openTrigger = React.useCallback((id: number | null) => setParam('trigger', id), [setParam]);
  const focusProposal = React.useCallback(
    (id: number | null) => setParam('proposal', id),
    [setParam],
  );
  const openOutput = React.useCallback((id: number | null) => setParam('output', id), [setParam]);
  return {
    conversationId,
    runId,
    triggerId,
    proposalId,
    outputId,
    selectConversation,
    focusRun,
    openTrigger,
    focusProposal,
    openOutput,
  };
}

/** 地址参数写入工厂：replace 写整数（只增删指定键，全程不 push）；可附清掉的键。 */
function useParamSetter(
  setParams: ReturnType<typeof useSearchParams>[1],
): (key: string, id: number | null, clear?: string[]) => void {
  return React.useCallback(
    (key: string, id: number | null, clear: string[] = []) => {
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          if (id === null) next.delete(key);
          else next.set(key, String(id));
          for (const other of clear) next.delete(other);
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );
}
