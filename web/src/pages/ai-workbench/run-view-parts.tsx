/**
 * 运行视图的三个区段（批次 3，02-ui §7.4–7.6）：结果（安全渲染摘要文本）、提案清单
 * （M-7 终审修复：待审批提案挂真实 ProposalCard + ProposalActions 审批按钮矩阵，
 * 其余状态渲染只读卡片行）、投递汇总。独立小组件守函数行数上限；文案与状态表见 02-ui §11。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { ProposalActions } from './proposal-actions';
import { ProposalCard, ProposalContent } from './proposal-card';
import type { useProposalActions } from './use-proposal-actions';
import type { ProposalView } from './workbench-model';
import { deliverySummaryText } from './workbench-model';

export function ResultSection({ summary }: { summary: string | null }): React.ReactElement {
  return (
    <section aria-labelledby="run-result-title">
      <h3 id="run-result-title" className="text-sm font-medium text-text">
        结果
      </h3>
      <p className="mt-1 whitespace-pre-wrap break-words text-body" data-testid="run-result">
        {summary ?? '没有生成结果'}
      </p>
    </section>
  );
}

/** 运行视图提案行视图（列表投影 + 审批所需字段；详情字段由列表接口同一响应提供）。 */
export type RunProposalItem = ProposalView;

/** 待审批提案：真实卡片 + 按钮矩阵（N1 闭环，AC-05-5 / AC-06-2 与文档一致）。 */
function PendingProposalCard({
  proposal,
  actions,
}: {
  proposal: RunProposalItem;
  actions: ReturnType<typeof useProposalActions>;
}): React.ReactElement {
  // 02-ui §6.7：待审批内容区默认收起（经「查看改动与影响 / 查看内容」展开）。
  // Phase 3 批 3（S4）：create 类待审批卡片默认展开（内容在批准前可见；两处各一行）。
  const [contentOpen, setContentOpen] = React.useState(proposal.kind === 'create');
  return (
    <li>
      <ProposalCard proposal={proposal}>
        {contentOpen ? (
          <ProposalContent proposal={proposal} />
        ) : (
          <p className="text-meta text-muted">内容已收起，点「查看改动与影响」展开</p>
        )}
        <ProposalActions
          proposal={proposal}
          actions={actions}
          onPrefill={() => undefined}
          contentOpen={contentOpen}
          onToggleContent={() => setContentOpen((previous) => !previous)}
        />
      </ProposalCard>
    </li>
  );
}

export function ProposalsSection({
  proposals,
  actions,
}: {
  proposals: RunProposalItem[];
  actions?: ReturnType<typeof useProposalActions>;
}): React.ReactElement | null {
  if (proposals.length === 0) return null;
  const pending = proposals.filter(
    (proposal) => proposal.status === 'pending' || proposal.status === 'awaiting_approval',
  );
  return (
    <section aria-labelledby="run-proposals-title">
      <h3 id="run-proposals-title" className="text-sm font-medium text-text">
        提案
      </h3>
      <ul className="mt-1 space-y-1">
        {proposals.map((proposal) =>
          actions !== undefined && pending.some((item) => item.id === proposal.id) ? (
            <PendingProposalCard key={proposal.id} proposal={proposal} actions={actions} />
          ) : (
            <li key={proposal.id} className="text-body">
              {proposal.number} · {proposal.title} · {proposal.statusLabel}
            </li>
          ),
        )}
      </ul>
    </section>
  );
}

export function DeliverySection({
  delivery,
}: {
  delivery: { total: number; failed: number; skipped: number };
}): React.ReactElement {
  return (
    <section aria-labelledby="run-delivery-title">
      <h3 id="run-delivery-title" className="text-sm font-medium text-text">
        投递
      </h3>
      <p className="mt-1 text-body text-muted" data-testid="run-delivery">
        {deliverySummaryText(delivery)}
      </p>
    </section>
  );
}

/** 运行视图上下文条（02-ui §7.2）：触发器名 / 类型、查看触发器、停止运行、进行中提示。 */
export function RunContextBar({
  run,
  onViewTrigger,
  onStop,
}: {
  run: { triggerId: number | null; triggerType: string | null; status: string };
  onViewTrigger(triggerId: number | null): void;
  onStop(): void;
}): React.ReactElement {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border bg-surface p-2.5"
      data-testid="run-context-bar"
    >
      <span className="text-body text-text">
        {run.triggerId !== null ? `触发器 #${run.triggerId}` : '触发器已删除'}
        {run.triggerType ? ` · ${run.triggerType === 'cron' ? '定时' : '事件'}` : ''}
      </span>
      <span className="flex gap-2">
        {run.triggerId !== null ? (
          <Button variant="ghost" size="sm" onClick={() => onViewTrigger(run.triggerId)}>
            查看触发器
          </Button>
        ) : null}
        {run.status === 'running' ? (
          <span className="flex items-center gap-2">
            <span role="status" className="text-meta text-muted">
              进行中 · 每 5 秒刷新
            </span>
            <Button variant="secondary" size="sm" data-testid="run-stop" onClick={onStop}>
              停止运行
            </Button>
          </span>
        ) : null}
      </span>
    </div>
  );
}
