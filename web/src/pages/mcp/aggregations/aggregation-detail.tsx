import { Plus, Trash2, Wrench } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SectionPanel } from '@/components/common/section-panel';
import type { CheckOutcome } from '@/components/mcp/check-model';
import { formatNumber } from '@/lib/format';
import type { McpAggregation } from '@/components/mcp/types';
import type { AggregationMember } from './aggregation-model';
import {
  AggregationDetailHeader,
  AggregationEndpointPanel,
  AggregationStatsPanel,
} from './aggregation-detail-header';
import { MemberList, type MemberCallbacks } from './member-list';

export interface AggregationDetailActions {
  onTokens: () => void;
  onExport: () => void;
  onEdit: () => void;
  onToggleEnabled: (enabled: boolean) => void;
  onCheck: () => void;
  onVersions: () => void;
  onDelete: () => void;
  onTools: () => void;
  onAddMember: () => void;
  onEditMember: (member: AggregationMember) => void;
  onDeleteMember: (member: AggregationMember) => void;
  onCheckMember: (member: AggregationMember) => void;
  onToggleMember: (member: AggregationMember, enabled: boolean) => void;
}

export interface AggregationDetailProps {
  aggregation: McpAggregation;
  members: AggregationMember[];
  checking: boolean;
  updating: boolean;
  memberChecking: (member: AggregationMember) => boolean;
  memberUpdating: (member: AggregationMember) => boolean;
  memberFeedback: Record<number, CheckOutcome>;
  onDismissMemberFeedback: (memberId: number) => void;
  actions: AggregationDetailActions;
}

function AggregationMembersPanel({
  members,
  checking,
  updating,
  feedback,
  onDismissFeedback,
  actions,
}: {
  members: AggregationMember[];
  checking: (member: AggregationMember) => boolean;
  updating: (member: AggregationMember) => boolean;
  feedback: Record<number, CheckOutcome>;
  onDismissFeedback: (memberId: number) => void;
  actions: AggregationDetailActions;
}) {
  const enabled = members.filter((member) => member.enabled).length;
  const callbacks: MemberCallbacks = {
    onEdit: actions.onEditMember,
    onDelete: actions.onDeleteMember,
    onCheck: actions.onCheckMember,
    onToggleEnabled: actions.onToggleMember,
  };
  return (
    <SectionPanel
      title="成员"
      meta={`${formatNumber(members.length)} 个 · 启用 ${formatNumber(enabled)} 个`}
      actions={
        <>
          <Button size="sm" variant="secondary" onClick={actions.onTools}>
            <Wrench aria-hidden className="size-3.5" />
            配置工具
          </Button>
          <Button size="sm" variant="primary" onClick={actions.onAddMember}>
            <Plus aria-hidden className="size-3.5" />
            添加 MCP
          </Button>
        </>
      }
      className="mb-3"
    >
      <MemberList
        members={members}
        callbacks={callbacks}
        checking={checking}
        updating={updating}
        feedback={feedback}
        onDismissFeedback={onDismissFeedback}
        onAdd={actions.onAddMember}
      />
    </SectionPanel>
  );
}

function AggregationDangerPanel({
  aggregation,
  members,
  onDelete,
}: {
  aggregation: McpAggregation;
  members: AggregationMember[];
  onDelete: () => void;
}) {
  return (
    <SectionPanel title="危险区" tone="danger" meta="删除不可恢复">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 text-body text-muted">
          删除聚合会同时删除 {formatNumber(members.length)} 个成员、
          {formatNumber(aggregation.tokenCount)} 个 Token 与全部工具开关，公开地址立即 404。
        </p>
        <Button variant="danger" onClick={onDelete}>
          <Trash2 aria-hidden className="size-3.5" />
          删除聚合
        </Button>
      </div>
    </SectionPanel>
  );
}

export function AggregationDetail(props: AggregationDetailProps) {
  return (
    <div data-testid="page-mcp-aggregate">
      <AggregationDetailHeader
        aggregation={props.aggregation}
        backTo="/aggregates?kind=mcp"
        checking={props.checking}
        onTokens={props.actions.onTokens}
        onExport={props.actions.onExport}
        onEdit={props.actions.onEdit}
        onToggleEnabled={props.actions.onToggleEnabled}
        onCheck={props.actions.onCheck}
        onVersions={props.actions.onVersions}
      />
      <AggregationEndpointPanel aggregation={props.aggregation} />
      <AggregationStatsPanel aggregation={props.aggregation} members={props.members} />
      <AggregationMembersPanel
        members={props.members}
        checking={props.memberChecking}
        updating={props.memberUpdating}
        feedback={props.memberFeedback}
        onDismissFeedback={props.onDismissMemberFeedback}
        actions={props.actions}
      />
      <AggregationDangerPanel
        aggregation={props.aggregation}
        members={props.members}
        onDelete={props.actions.onDelete}
      />
    </div>
  );
}
