import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { JsonObject } from '@/lib/api-types';
import { queryKeys } from '@/lib/query-keys';
import { errorMessage } from '@/lib/errors';
import { AggregateToolbar } from './aggregate-toolbar';
import { AggregateTypePicker } from './aggregate-type-picker';
import { AggregateGrid } from './aggregate-grid';
import { AggregateDialogs } from './aggregate-dialogs';
import { AiAggregatesOverview } from './ai-aggregates-overview';

import { McpAggregationEditorDialog } from '@/pages/mcp/aggregations/aggregation-editor-dialog';
import { DeleteAggregationConfirm } from '@/pages/mcp/aggregations/aggregation-dialogs';
import { CheckResultDialog } from '@/components/mcp/check-result-dialog';
import {
  useAggregateMutations,
  useAggregateTargets,
  useAggregatesData,
  useMcpAggregationMutations,
} from './use-aggregates-page';

type AggregatesData = ReturnType<typeof useAggregatesData>;
type AggregatesTargets = ReturnType<typeof useAggregateTargets>;
type AggregatesMutations = ReturnType<typeof useAggregateMutations>;
type McpMutations = ReturnType<typeof useMcpAggregationMutations>;

/** MCP 编辑器、删除确认与体检结果。 */
function McpAggregationLayers({
  data,
  targets,
  mcpMutations,
}: {
  data: AggregatesData;
  targets: AggregatesTargets;
  mcpMutations: McpMutations;
}) {
  return (
    <>
      <McpAggregationEditorDialog
        open={targets.mcpEditorOpen}
        onOpenChange={(next) => {
          targets.setMcpEditorOpen(next);
          if (!next) targets.setMcpEditing(null);
        }}
        aggregation={targets.mcpEditing}
        onSaved={(_aggregation, created) => {
          if (created) data.setKind('mcp');
        }}
      />
      <DeleteAggregationConfirm
        target={targets.mcpDeleteTarget}
        pending={mcpMutations.deleteMutation.isPending}
        error={
          mcpMutations.deleteMutation.error ? errorMessage(mcpMutations.deleteMutation.error) : null
        }
        onClose={() => targets.setMcpDeleteTarget(null)}
        onConfirm={() => {
          const target = targets.mcpDeleteTarget;
          if (target) mcpMutations.deleteMutation.mutate(target);
        }}
      />
      <CheckResultDialog
        open={Boolean(mcpMutations.checkResult)}
        onOpenChange={(next) => {
          if (!next) mcpMutations.dismissCheckOutcomes();
        }}
        aggregationName={mcpMutations.checkResult?.name || ''}
        outcomes={mcpMutations.checkResult?.outcomes ?? []}
      />
    </>
  );
}

/** 普通聚合编辑器、类型弹窗、MCP 编辑器与 MCP 删除确认。 */
function AggregatesPageDialogs({
  data,
  targets,
  mutations,
  mcpMutations,
}: {
  data: AggregatesData;
  targets: AggregatesTargets;
  mutations: AggregatesMutations;
  mcpMutations: McpMutations;
}) {
  const queryClient = useQueryClient();
  const resourcesState = data.resourcesState;
  return (
    <>
      <AggregateDialogs
        editorOpen={targets.editorOpen}
        onEditorOpenChange={targets.setEditorOpen}
        returnFocusRef={targets.returnFocusRef}
        editing={targets.editing}
        defaultKind={targets.createKind}
        resources={data.resources.data?.items || []}
        resourcesState={resourcesState}
        subscriptions={(data.subscriptions.data?.items || []) as JsonObject[]}
        overview={data.overview.data}
        onSaved={() => void queryClient.invalidateQueries({ queryKey: queryKeys.aggregates })}
        onSwitchToMcp={() => targets.openMcpEditor(null)}
        wizardTarget={targets.wizardTarget}
        onWizardClose={() => targets.setWizardTarget(null)}
        formatsTarget={targets.formatsTarget}
        onFormatsClose={() => targets.setFormatsTarget(null)}
        checksTarget={targets.checksTarget}
        onChecksClose={() => targets.setChecksTarget(null)}
        aiTarget={targets.aiTarget}
        onAiClose={() => targets.setAiTarget(null)}
        subscriptionsOpen={targets.subscriptionsOpen}
        onSubscriptionsClose={() => targets.setSubscriptionsOpen(false)}
        formats={data.formats}
        deleteTarget={targets.deleteTarget}
        onDeleteClose={() => targets.setDeleteTarget(null)}
        deleting={mutations.deleting}
        onDeleteConfirm={() => void mutations.remove()}
      />
      <McpAggregationLayers data={data} targets={targets} mcpMutations={mcpMutations} />
    </>
  );
}

function aiOverview(data: AggregatesData) {
  if (data.kind !== 'ai' || data.aggregates.isError) return null;
  return (
    <AiAggregatesOverview
      aggregates={data.aiAggregates}
      resources={data.resources.data?.items ?? null}
      resourcesState={data.resourcesState}
      loading={data.aggregates.isPending}
    />
  );
}

function aggregatesToolbar({ data, onCreate }: { data: AggregatesData; onCreate: () => void }) {
  return (
    <AggregateToolbar
      kind={data.kind}
      counts={data.counts}
      stats={data.totals}
      normalState={data.normalState}
      mcpState={data.mcpState}
      resultCount={data.resultCount}
      search={data.search}
      refreshing={data.aggregates.isFetching || data.mcpAggregations.isFetching}
      overview={aiOverview(data)}
      onKindChange={data.setKind}
      onSearchChange={data.setSearch}
      onRefresh={data.refreshAll}
      onCreate={onCreate}
    />
  );
}

/** 工具栏与聚合网格。 */
function aggregatesMain({
  data,
  targets,
  mutations,
  mcpMutations,
  onCreate,
}: {
  data: AggregatesData;
  targets: AggregatesTargets;
  mutations: AggregatesMutations;
  mcpMutations: McpMutations;
  onCreate: () => void;
}) {
  return (
    <div className="flex flex-col">
      {aggregatesToolbar({ data, onCreate })}
      <AggregateGrid
        aggregates={data.filtered}
        mcpAggregations={data.filteredMcp}
        kind={data.kind}
        search={data.search}
        loading={data.aggregates.isPending}
        error={data.aggregates.error}
        mcpLoading={data.mcpAggregations.isPending}
        mcpError={data.mcpAggregations.error}
        mcpWarning={data.mcpWarning}
        resources={data.resources.data?.items ?? null}
        resourcesState={data.resourcesState}
        now={data.expiryNow}
        togglingId={mutations.togglingId}
        mcpTogglingId={mcpMutations.togglingId}
        checkingId={mcpMutations.checkingId}
        onRetry={() => void data.aggregates.refetch()}
        onRetryMcp={() => void data.mcpAggregations.refetch()}
        onClearFilters={data.clearFilters}
        onEdit={targets.openEditor}
        onWizard={targets.setWizardTarget}
        onFormats={targets.setFormatsTarget}
        onTvboxCheck={targets.setChecksTarget}
        onAiInfo={targets.setAiTarget}
        onDelete={targets.setDeleteTarget}
        onToggle={(aggregate, enabled) => void mutations.toggle(aggregate, enabled)}
        onMcpEdit={(aggregation) => targets.openMcpEditor(aggregation)}
        onMcpDelete={targets.setMcpDeleteTarget}
        onMcpCheck={(aggregation) => mcpMutations.checkMutation.mutate(aggregation)}
        onMcpToggle={(aggregation, enabled) =>
          mcpMutations.toggleMutation.mutate({ id: aggregation.id, enabled })
        }
      />
    </div>
  );
}

export default function AggregatesPage() {
  const queryClient = useQueryClient();
  const data = useAggregatesData();
  const targets = useAggregateTargets();
  const [typePickerOpen, setTypePickerOpen] = useState(false);
  const createTriggerRef = useRef<HTMLElement | null>(null);
  const mutations = useAggregateMutations(
    () => queryClient.invalidateQueries({ queryKey: queryKeys.aggregates }),
    targets.deleteTarget,
    targets.setDeleteTarget,
  );
  const mcpMutations = useMcpAggregationMutations(() => targets.setMcpDeleteTarget(null));
  const openCreate = () => {
    if (data.kind === 'all') {
      createTriggerRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setTypePickerOpen(true);
      return;
    }
    if (data.kind === 'mcp') {
      targets.openMcpEditor(null);
      return;
    }
    targets.openEditor(null, data.kind);
  };
  return (
    <div data-testid="page-aggregates" className="flex flex-col gap-3">
      {aggregatesMain({ data, targets, mutations, mcpMutations, onCreate: openCreate })}
      <AggregateTypePicker
        open={typePickerOpen}
        onOpenChange={setTypePickerOpen}
        onSelect={(kind) => {
          setTypePickerOpen(false);
          targets.openEditor(null, kind, createTriggerRef.current);
        }}
      />
      <div className="flex flex-wrap items-center gap-2 border-t border-border-soft pt-3">
        <span className="text-meta text-muted">代理订阅与 Sub-Store 引擎</span>
        <ManageSubscriptionsButton onOpen={() => targets.setSubscriptionsOpen(true)} />
      </div>
      <AggregatesPageDialogs
        data={data}
        targets={targets}
        mutations={mutations}
        mcpMutations={mcpMutations}
      />
    </div>
  );
}

/** 命中区 = 按钮（<900 抬到 --tap-min，按一行行高等量负 margin 抵消）；焦点环在内层文字上。 */
function ManageSubscriptionsButton({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      type="button"
      className="group/hit inline-flex items-center text-label text-accent underline-offset-4 hover:underline max-lg:focus-visible:outline-none! max-lg:-my-[calc((var(--tap-min)-1lh)/2)] max-lg:min-h-[var(--tap-min)]"
      onClick={onOpen}
    >
      <span className="max-lg:group-focus-visible/hit:outline-2 max-lg:group-focus-visible/hit:outline-offset-2 max-lg:group-focus-visible/hit:outline-focus">
        管理订阅、密钥与体检
      </span>
    </button>
  );
}
