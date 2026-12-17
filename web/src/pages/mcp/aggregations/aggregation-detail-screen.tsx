import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import type { McpAggregation } from '@/components/mcp/types';
import { AggregateVersionDialog } from '@/pages/aggregates/aggregate-version-dialog';
import { AggregationDetail, type AggregationDetailActions } from './aggregation-detail';
import { CheckResultDialog } from '@/components/mcp/check-result-dialog';
import { McpAggregationEditorDialog } from './aggregation-editor-dialog';
import { McpMemberEditorDialog } from './member-editor-dialog';
import {
  AggregationEndpointDialogs,
  DeleteAggregationConfirm,
  DeleteMemberConfirm,
  type EndpointDialogKind,
} from './aggregation-dialogs';
import { membersOf, type AggregationMember } from './aggregation-model';
import { useAggregateMutations, useMemberMutations } from './use-detail-mutations';

interface DetailDialogState {
  editorOpen: boolean;
  editing: McpAggregation | null;
  memberEditorOpen: boolean;
  editingMember: AggregationMember | null;
  endpointKind: EndpointDialogKind | null;
  deleteOpen: boolean;
  deleteMember: AggregationMember | null;
  versionsOpen: boolean;
}

const INITIAL_DIALOGS: DetailDialogState = {
  editorOpen: false,
  editing: null,
  memberEditorOpen: false,
  editingMember: null,
  endpointKind: null,
  deleteOpen: false,
  deleteMember: null,
  versionsOpen: false,
};

interface DetailDialogsProps {
  aggregation: McpAggregation;
  dialogs: DetailDialogState;
  onChange: (patch: Partial<DetailDialogState>) => void;
  aggregate: ReturnType<typeof useAggregateMutations>;
  memberMutations: ReturnType<typeof useMemberMutations>;
}

function AggregationVersionLayer({
  aggregation,
  open,
  onOpenChange,
}: {
  aggregation: McpAggregation;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const onRestored = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregation(aggregation.id) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregations });
  };
  return (
    <AggregateVersionDialog
      open={open}
      onOpenChange={onOpenChange}
      scope="mcp"
      target={{
        id: aggregation.id,
        name: aggregation.name,
        revision: aggregation.revision,
      }}
      onRestored={onRestored}
    />
  );
}

function AggregationDetailDialogs(props: DetailDialogsProps) {
  const { aggregation, dialogs, onChange, aggregate, memberMutations } = props;
  return (
    <>
      <AggregationVersionLayer
        aggregation={aggregation}
        open={dialogs.versionsOpen}
        onOpenChange={(next) => onChange({ versionsOpen: next })}
      />
      <McpAggregationEditorDialog
        open={dialogs.editorOpen}
        onOpenChange={(next) =>
          onChange({ editorOpen: next, editing: next ? dialogs.editing : null })
        }
        aggregation={dialogs.editing}
      />
      <McpMemberEditorDialog
        open={dialogs.memberEditorOpen}
        onOpenChange={(next) =>
          onChange({ memberEditorOpen: next, editingMember: next ? dialogs.editingMember : null })
        }
        aggregationId={aggregation.id}
        member={dialogs.editingMember}
      />
      {dialogs.endpointKind ? (
        <AggregationEndpointDialogs
          endpoint={{ type: 'aggregation', id: aggregation.id, name: aggregation.name }}
          kind={dialogs.endpointKind}
          onClose={() => onChange({ endpointKind: null })}
        />
      ) : null}
      <DeleteAggregationConfirm
        target={dialogs.deleteOpen ? aggregation : null}
        pending={aggregate.deleteMutation.isPending}
        error={aggregate.deleteMutation.error ? errorMessage(aggregate.deleteMutation.error) : null}
        onClose={() => onChange({ deleteOpen: false })}
        onConfirm={() => aggregate.deleteMutation.mutate()}
      />
      <DeleteMemberConfirm
        target={dialogs.deleteMember}
        pending={memberMutations.deleteMutation.isPending}
        error={
          memberMutations.deleteMutation.error
            ? errorMessage(memberMutations.deleteMutation.error)
            : null
        }
        onClose={() => onChange({ deleteMember: null })}
        onConfirm={() =>
          dialogs.deleteMember && memberMutations.deleteMutation.mutate(dialogs.deleteMember)
        }
      />
    </>
  );
}

export function AggregationDetailScreen({ aggregation }: { aggregation: McpAggregation }) {
  const members = membersOf(aggregation);
  const aggregate = useAggregateMutations(aggregation.id, aggregation.name);
  const memberMutations = useMemberMutations(aggregation.id);
  const [dialogs, setDialogs] = React.useState<DetailDialogState>(INITIAL_DIALOGS);
  const onChange = (patch: Partial<DetailDialogState>) =>
    setDialogs((prev) => ({ ...prev, ...patch }));
  const actions: AggregationDetailActions = {
    onTokens: () => onChange({ endpointKind: 'tokens' }),
    onExport: () => onChange({ endpointKind: 'export' }),
    onEdit: () => onChange({ editorOpen: true, editing: aggregation }),
    onToggleEnabled: (enabled) => aggregate.updateMutation.mutate({ enabled }),
    onCheck: () => aggregate.checkMutation.mutate(members),
    onVersions: () => onChange({ versionsOpen: true }),
    onDelete: () => onChange({ deleteOpen: true }),
    onTools: () => onChange({ endpointKind: 'tools' }),
    onAddMember: () => onChange({ memberEditorOpen: true, editingMember: null }),
    onEditMember: (member) => onChange({ memberEditorOpen: true, editingMember: member }),
    onDeleteMember: (member) => onChange({ deleteMember: member }),
    onCheckMember: (member) => memberMutations.checkMutation.mutate(member),
    onToggleMember: (member, enabled) =>
      memberMutations.updateMutation.mutate({ member, input: { enabled } }),
  };
  return (
    <>
      <AggregationDetail
        aggregation={aggregation}
        members={members}
        checking={aggregate.checkMutation.isPending}
        updating={aggregate.updateMutation.isPending}
        memberChecking={(member) =>
          memberMutations.checkMutation.isPending &&
          memberMutations.checkMutation.variables?.id === member.id
        }
        memberUpdating={(member) =>
          memberMutations.updateMutation.isPending &&
          memberMutations.updateMutation.variables?.member.id === member.id
        }
        memberFeedback={memberMutations.memberFeedback}
        onDismissMemberFeedback={memberMutations.dismissMemberFeedback}
        actions={actions}
      />
      <CheckResultDialog
        open={Boolean(aggregate.checkResult)}
        onOpenChange={(next) => {
          if (!next) aggregate.dismissCheckOutcomes();
        }}
        aggregationName={aggregate.checkResult?.name || aggregation.name}
        outcomes={aggregate.checkResult?.outcomes ?? []}
      />
      <AggregationDetailDialogs
        aggregation={aggregation}
        dialogs={dialogs}
        onChange={onChange}
        aggregate={aggregate}
        memberMutations={memberMutations}
      />
    </>
  );
}
