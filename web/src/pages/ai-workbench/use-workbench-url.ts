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

/** 正整数 1–12 位且不含前导零（m7：与后端契约 {id} pattern 一致；拒绝而非规范化）。 */
const STRICT_NUMERIC_ID = /^[1-9][0-9]{0,11}$/;

function parsePositiveInt(value: string | null): number | null {
  if (value === null || !STRICT_NUMERIC_ID.test(value)) return null;
  return Number(value);
}

export type ResultKey = 'trigger' | 'output';

export function useWorkbenchUrl(): WorkbenchUrlState & {
  selectConversation(id: number | null): void;
  focusRun(runId: number | null): void;
  openTrigger(triggerId: number | null): void;
  focusProposal(proposalId: number | null): void;
  openOutput(outputId: number | null): void;
  /** 完成提案「查看结果」：同页 replace 写目标键，清 run/proposal 与另一对象键，保留 conversation。 */
  openResult(key: ResultKey, id: number | null): void;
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
  const openResult = React.useCallback(
    (key: ResultKey, id: number | null) => {
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          // 清除清单（S3 裁决）：run / proposal / 另一对象键；conversation 保留（无则不添加）。
          next.delete('run');
          next.delete('proposal');
          next.delete(key === 'trigger' ? 'output' : 'trigger');
          if (id === null) next.delete(key);
          else next.set(key, String(id));
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );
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
    openResult,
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
