/**
 * 计划步骤卡（Phase 4 批 6，02-ui §3.1）：既有 ProposalCard + ProposalActions 增强；
 * 序号 / 依赖行 / 无预演差异说明 / 受阻说明行；不改非计划提案行为。
 */
import * as React from 'react';
import { ProposalCard, ProposalContent } from './proposal-card';
import { ProposalActions } from './proposal-actions';
import { blockedReasonText, type PlanBlockedReason } from './plan-model';
import type { ProposalView } from './workbench-model';
import type { useProposalActions } from './use-proposal-actions';

type ProposalActionsApi = ReturnType<typeof useProposalActions>;
type PrefillFn = (
  prefix: string,
  reference: { type: string; id: string; label: string } | null,
) => void;

export interface PlanStepMeta {
  stepNo: number;
  dependsOnStep: number | null;
  dryRunDeferred: boolean;
}

export function PlanStepCard({
  proposal,
  meta,
  blocked,
  locked,
  actions,
  onPrefill,
  onOpenResult,
}: {
  proposal: ProposalView;
  meta: PlanStepMeta;
  blocked?: PlanBlockedReason;
  locked: boolean;
  actions: ProposalActionsApi;
  onPrefill: PrefillFn;
  onOpenResult?: (key: 'trigger' | 'output', id: number | null, initialTab?: 'draft') => void;
}): React.ReactElement {
  const blockedNoteId = React.useId();
  const [contentOpen, setContentOpen] = React.useState(
    proposal.status !== 'awaiting_approval' || proposal.kind === 'create',
  );
  return (
    <li data-testid="plan-step" data-step-no={meta.stepNo}>
      <ProposalCard proposal={proposal} stepNo={meta.stepNo} dependsOnStep={meta.dependsOnStep}>
        {contentOpen ? (
          <ProposalContent
            proposal={proposal}
            dryRunDeferred={meta.dryRunDeferred}
            dependsOnStep={meta.dependsOnStep}
          />
        ) : (
          <p className="text-meta text-muted">内容已收起，点「查看改动与影响」展开</p>
        )}
        {blocked !== undefined ? (
          <p
            id={blockedNoteId}
            data-testid="plan-step-blocked"
            className="mt-2 text-meta text-muted"
          >
            {blockedReasonText(blocked)}
          </p>
        ) : null}
        <ProposalActions
          proposal={proposal}
          actions={actions}
          onPrefill={onPrefill}
          contentOpen={contentOpen}
          onToggleContent={() => setContentOpen((previous) => !previous)}
          onOpenResult={onOpenResult}
          blocked={blocked}
          locked={locked}
          blockedNoteId={blocked !== undefined ? blockedNoteId : undefined}
        />
      </ProposalCard>
    </li>
  );
}
