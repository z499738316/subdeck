/**
 * 触发器详情 / 运行视图抽屉编排 + 深链落地（批次 3，02-ui §8；M-7 终审修复）：
 * trigger 参数进入即开详情抽屉；run 参数（含 trigger+run 组合）切运行视图；
 * proposal 参数取提案所属运行；关闭目标视图清参（replace，m1 一并修复——
 * run/proposal 深链关闭后不再残留地址参数）。
 */
import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import type { TriggerListItem } from './use-triggers';
import type { useWorkbenchUrl } from './use-workbench-url';

async function locateProposalRun(id: number): Promise<{ runId: number | null }> {
  const response = await aiWorkbenchApi.proposalGet(id);
  return { runId: response.data.runId ?? null };
}

/** 批次 3：触发器详情 / 运行视图抽屉编排 + 深链落地（trigger / run 分流）。 */
export function useTriggerViews(url: ReturnType<typeof useWorkbenchUrl>): {
  detailId: number | null;
  openDetail(trigger: TriggerListItem | number, entry?: HTMLElement | null): void;
  closeDetail(): void;
  runViewId: number | null;
  openRun(runId: number): void;
  closeRun(): void;
  detailEntryRef: React.RefObject<HTMLElement | null>;
} {
  const queryClient = useQueryClient();
  const [detailId, setDetailId] = React.useState<number | null>(null);
  const [runViewId, setRunViewId] = React.useState<number | null>(null);
  const detailEntryRef = React.useRef<HTMLElement | null>(null);
  const openDetail = React.useCallback(
    (trigger: TriggerListItem | number, entry?: HTMLElement | null) => {
      setDetailId(typeof trigger === 'number' ? trigger : trigger.id);
      if (entry) detailEntryRef.current = entry;
    },
    [],
  );
  const closeDetail = React.useCallback(() => {
    setDetailId(null);
    if (url.triggerId !== null) url.openTrigger(null);
  }, [url]);
  // M-7：openRun 同步地址（run 参数可恢复，关闭清参——m1）。
  const openRun = React.useCallback(
    (runId: number) => {
      setRunViewId(runId);
      if (url.runId !== runId) url.focusRun(runId);
    },
    [url],
  );
  const closeRun = React.useCallback(() => {
    setRunViewId(null);
    // m1 终审修复：深链 run/proposal 关闭运行视图后清地址参数（刷新不重开）。
    if (url.runId !== null) url.focusRun(null);
    if (url.proposalId !== null) url.focusProposal(null);
  }, [url]);
  // 深链 trigger 参数：进入页面即打开详情抽屉（刷新可恢复，关闭清参）。
  React.useEffect(() => {
    if (url.triggerId !== null) setDetailId(url.triggerId);
  }, [url.triggerId]);
  // M-7：深链 run 参数（含 trigger+run 组合）切运行视图——诊断链接直达该运行。
  React.useEffect(() => {
    if (url.runId !== null) setRunViewId(url.runId);
  }, [url.runId]);
  React.useEffect(() => {
    if (url.proposalId === null) return;
    void queryClient
      .fetchQuery({
        queryKey: ['ai-workbench', 'proposal-locate', url.proposalId],
        queryFn: () => locateProposalRun(url.proposalId as number),
      })
      .then((detail) => {
        if (detail?.runId !== null && detail?.runId !== undefined) setRunViewId(detail.runId);
      })
      .catch(() => undefined);
  }, [queryClient, url.proposalId]);
  return { detailId, openDetail, closeDetail, runViewId, openRun, closeRun, detailEntryRef };
}

/**
 * 触发器段预填桥（批次 3）：WorkbenchPageView 是纯组合层，经 CustomEvent 把
 * 「＋ 新建 / 开关经提案 / 在对话中修改」的预填转发到页面 composer + 输入框
 * （不自动发送，T-F-07；引用只提交 type + 数字 id）。
 */
export function useTriggerPrefillBridge(
  composer: {
    prefill(request: {
      prefix: string;
      reference: { type: string; id: string; label: string } | null;
    }): void;
  },
  inputRef: React.RefObject<HTMLTextAreaElement | null>,
): void {
  React.useEffect(() => {
    const handler = (event: Event): void => {
      // m3 终审修复：事件总线路径与 React 回调同强度——prefix 必为字符串且限长
      // 2000（防异常数据撑爆输入框）；reference.id 必须是数字字符串（只提交数字 id）、
      // label 限长 120；不合法整体丢弃（不预填）。
      const detail = (event as CustomEvent).detail as {
        prefix: string;
        reference: { type: string; id: string; label: string } | null;
      } | null;
      if (!detail || typeof detail.prefix !== 'string' || detail.prefix.length > 2000) return;
      if (
        detail.reference !== null &&
        (typeof detail.reference !== 'object' ||
          !/^[0-9]{1,12}$/.test(String(detail.reference.id ?? '')) ||
          typeof detail.reference.type !== 'string' ||
          detail.reference.type.length > 32 ||
          (typeof detail.reference.label === 'string' && detail.reference.label.length > 120))
      ) {
        return;
      }
      composer.prefill({ prefix: detail.prefix, reference: detail.reference });
      inputRef.current?.focus();
    };
    window.addEventListener('subdeck:workbench-prefill', handler);
    return () => window.removeEventListener('subdeck:workbench-prefill', handler);
  }, [composer, inputRef]);
}

/** M-7（N1 闭环）：运行来源缓存与待审批定位（trigger 来源运行 → 运行视图抽屉）。 */
export function useTriggerRunLocator(
  runs: Array<{ id: number; source: string }>,
  triggers: { openRun(runId: number): void },
): {
  isTriggerRun(runId: number): boolean;
  onLocateTriggerRun(runId: number): void;
} {
  const runSourceRef = React.useRef(new Map<number, string>());
  React.useEffect(() => {
    for (const run of runs) runSourceRef.current.set(run.id, run.source);
  }, [runs]);
  const isTriggerRun = React.useCallback((runId: number): boolean => {
    const cached = runSourceRef.current.get(runId);
    if (cached !== undefined) return cached === 'trigger';
    // 缓存未命中：查详情接口（无法同步返回——先按未知处理 false，详情返回后补缓存；
    // 定位偏差由用户重试一次兜底）。
    void aiWorkbenchApi
      .runDetail(runId)
      .then((detail) => {
        runSourceRef.current.set(runId, detail.data.source);
      })
      .catch(() => undefined);
    return false;
  }, []);
  const onLocateTriggerRun = React.useCallback(
    (runId: number) => triggers.openRun(runId),
    [triggers],
  );
  return { isTriggerRun, onLocateTriggerRun };
}
