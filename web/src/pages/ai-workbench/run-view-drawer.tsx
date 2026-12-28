/**
 * 运行视图抽屉（批次 3，02-ui §7）：触发器来源运行——上下文条（查看触发器 / 停止运行）
 * + 既有运行卡片（无「重试」、带「下次触发」）+ 结果（安全渲染摘要）+ 提案（可审批）+ 投递。
 * 进行中每 5 秒轮询详情，终态即停（§7.7）。
 */
import * as React from 'react';
import { InlineError } from '@/components/common/inline-error';
import { SideDrawer } from '@/components/common/side-drawer';
import { RunCard, parseDiagnosis } from './run-card';
import { formatRunTime } from './workbench-model';
import { DeliverySection, ProposalsSection, ResultSection, RunContextBar } from './run-view-parts';
import { useRunViewData, type RunDetailShape } from './run-view-data';
import type { useProposalActions } from './use-proposal-actions';

export interface RunViewDrawerProps {
  runId: number | null;
  open: boolean;
  onOpenChange(open: boolean): void;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  schedulerEnabled: boolean | null;
  /** 上下文条「查看触发器」：关运行视图、开触发器详情。 */
  onViewTrigger(triggerId: number | null): void;
  onRetryRun(input: string): void;
  announce(text: string): void;
  /** M-7（N1 闭环）：待审批提案的审批按钮矩阵实例（页面级共享；不传则只读展示）。 */
  actions?: ReturnType<typeof useProposalActions>;
}

export function RunViewDrawer({
  runId,
  open,
  onOpenChange,
  returnFocusRef,
  schedulerEnabled,
  onViewTrigger,
  onRetryRun,
  announce,
  actions,
}: RunViewDrawerProps): React.ReactElement {
  const view = useRunViewData({ runId, open, schedulerEnabled, announce });
  const run = view.run;
  const proposals = view.proposals;

  return (
    <SideDrawer
      open={open}
      onOpenChange={onOpenChange}
      width="wide"
      returnFocusRef={returnFocusRef}
      title="触发器运行"
      description={run ? `#${run.id} · ${formatRunTime(null)} · 系统发起` : undefined}
    >
      {view.isError ? (
        <InlineError message="运行读取失败" onRetry={() => view.refetch()} />
      ) : view.isPending || !run ? (
        <div role="status" aria-busy="true" className="space-y-3">
          {[0, 1, 2].map((index) => (
            <div key={index} className="sd-skeleton h-10 w-full" />
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          <RunContextBar run={run} onViewTrigger={onViewTrigger} onStop={view.stopRun} />
          {run.source === 'trigger' ? (
            <RunCard
              run={runCardShapeOf(run)}
              live={null}
              diagnosis={parseDiagnosis(run.diagnosis)}
              highlighted={false}
              triggerSource
              nextFire={view.nextFire}
              onRetryRun={onRetryRun}
              onOpenSettings={() => undefined}
            />
          ) : null}
          <ResultSection summary={readSummaryText(run.summary)} />
          <ProposalsSection proposals={proposals} actions={actions} />
          {run.delivery ? <DeliverySection delivery={run.delivery} /> : null}
        </div>
      )}
    </SideDrawer>
  );
}

/** 运行行 → RunCard 视图形状（运行视图里非空字段由后端投影保证）。 */
/** m2 终审修复：运行行全量字段透传（agent / statusLabel / model 为真实值，不写死）。 */
function runCardShapeOf(run: RunDetailShape): Parameters<typeof RunCard>[0]['run'] {
  return {
    ...run,
    startedBy: run.startedBy === '' ? 'system' : run.startedBy,
  } as Parameters<typeof RunCard>[0]['run'];
}

function readSummaryText(summary: Record<string, unknown> | null): string | null {
  if (summary === null) return null;
  const conclusion = summary['conclusion'];
  if (typeof conclusion === 'string' && conclusion !== '') return conclusion;
  const text = summary['text'];
  if (typeof text === 'string' && text !== '') return text;
  return null;
}
