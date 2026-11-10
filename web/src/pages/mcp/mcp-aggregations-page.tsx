import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { JsonObject, McpAggregation } from '@/lib/api-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { useStringParam } from '@/hooks/use-url-state';
import { McpAggregationEditorDialog } from './aggregations/aggregation-editor-dialog';
import {
  AggregationEndpointDialogs,
  DeleteAggregationConfirm,
} from './aggregations/aggregation-dialogs';
import { AggregationListSection } from './aggregations/aggregation-list';
import type { AggregationCallbacks } from './aggregations/aggregation-card';
import { notifyAggregationCheck } from './aggregations/check-notify';
import { filterAggregations } from './aggregations/aggregation-model';

function useAggregationActions(onDelete: () => void) {
  const queryClient = useQueryClient();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregations });
  };
  const checkMutation = useMutation({
    mutationFn: (aggregation: McpAggregation) => api.checkMcpAggregation(aggregation.id),
    onSuccess: (data) => {
      notifyAggregationCheck(data);
      invalidate();
    },
    onError: (error) => toast.error('检查失败', errorMessage(error)),
  });
  const updateMutation = useMutation({
    mutationFn: ({ id, input }: { id: number; input: JsonObject }) =>
      api.updateMcpAggregation(id, input),
    onSuccess: () => invalidate(),
    onError: (error) => toast.error('更新失败', errorMessage(error)),
  });
  const deleteMutation = useMutation({
    mutationFn: (aggregation: McpAggregation) => api.deleteMcpAggregation(aggregation.id),
    onSuccess: (_data, aggregation) => {
      toast.success('聚合已删除', `${aggregation.name} 的成员与 Token 已全部删除`);
      invalidate();
      onDelete();
    },
    onError: (error) => toast.error('删除失败', errorMessage(error)),
  });
  return { checkMutation, updateMutation, deleteMutation };
}

export default function McpAggregationsPage() {
  const [query, setQuery] = useStringParam('q', '', { replace: true });
  const [editorOpen, setEditorOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<McpAggregation | null>(null);
  const [tokenTarget, setTokenTarget] = React.useState<McpAggregation | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<McpAggregation | null>(null);
  const { checkMutation, updateMutation, deleteMutation } = useAggregationActions(() =>
    setDeleteTarget(null),
  );
  const aggregationsQuery = useQuery({
    queryKey: queryKeys.mcpAggregations,
    queryFn: () => api.mcpAggregations(),
  });
  const data = aggregationsQuery.data;
  const items = data?.items ?? [];
  const visible = filterAggregations(items, query);
  const openEditor = (aggregation: McpAggregation | null) => {
    setEditing(aggregation);
    setEditorOpen(true);
  };
  const callbacks: AggregationCallbacks = {
    onEdit: openEditor,
    onDelete: setDeleteTarget,
    onCheck: (aggregation) => checkMutation.mutate(aggregation),
    onToggleEnabled: (aggregation, enabled) =>
      updateMutation.mutate({ id: aggregation.id, input: { enabled } }),
    onTokens: setTokenTarget,
  };
  const checking = (aggregation: McpAggregation) =>
    checkMutation.isPending && checkMutation.variables?.id === aggregation.id;
  const updating = (aggregation: McpAggregation) =>
    updateMutation.isPending && updateMutation.variables?.id === aggregation.id;
  return (
    <div data-testid="page-mcp-aggregations">
      <AggregationListSection
        query={query}
        onQueryChange={setQuery}
        data={data}
        pending={aggregationsQuery.isPending}
        error={aggregationsQuery.isError ? aggregationsQuery.error : null}
        visible={visible}
        callbacks={callbacks}
        checking={checking}
        updating={updating}
        onCreate={() => openEditor(null)}
        onRetry={() => void aggregationsQuery.refetch()}
      />
      <McpAggregationEditorDialog
        open={editorOpen}
        onOpenChange={(next) => {
          setEditorOpen(next);
          if (!next) setEditing(null);
        }}
        aggregation={editing}
      />
      {tokenTarget ? (
        <AggregationEndpointDialogs
          endpoint={{ type: 'aggregation', id: tokenTarget.id, name: tokenTarget.name }}
          kind="tokens"
          onClose={() => setTokenTarget(null)}
        />
      ) : null}
      <DeleteAggregationConfirm
        target={deleteTarget}
        pending={deleteMutation.isPending}
        error={deleteMutation.error ? errorMessage(deleteMutation.error) : null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => deleteTarget && deleteMutation.mutate(deleteTarget)}
      />
    </div>
  );
}
