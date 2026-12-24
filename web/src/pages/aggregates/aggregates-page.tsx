import { useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import type { McpAggregationView } from '@/lib/contracts/generated';
import { queryKeys } from '@/lib/query-keys';
import { errorMessage } from '@/lib/errors';
import type { Aggregate } from './aggregate-types';
import { AggregateVersionDialog } from './aggregate-version-dialog';
import { useVersionDialogRequest, type VersionDialogRequestState } from './version-dialog-request';
import { Alert } from './ui-bits';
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
  onEditorSaved,
  onEditorVersions,
}: {
  data: AggregatesData;
  targets: AggregatesTargets;
  mutations: AggregatesMutations;
  mcpMutations: McpMutations;
  onEditorSaved: (aggregate?: unknown, warnings?: string[]) => void;
  onEditorVersions: (aggregate: Aggregate, draftDirty: boolean) => void;
}) {
  const resourcesState = data.resourcesState;
  return (
    <>
      <AggregateDialogs
        editorOpen={targets.editorOpen}
        onEditorOpenChange={targets.setEditorOpen}
        returnFocusRef={targets.returnFocusRef}
        editing={targets.editing}
        defaultKind={targets.createKind}
        resources={data.resources.data?.data || []}
        resourcesTotal={data.resourcesTotal}
        resourcesState={resourcesState}
        subscriptions={data.subscriptions.data?.data || []}
        subscriptionsTotal={data.subscriptionsTotal}
        overview={data.overview.data}
        onSaved={onEditorSaved}
        onSwitchToMcp={() => targets.openMcpEditor(null)}
        onVersions={onEditorVersions}
        formatsTarget={targets.formatsTarget}
        onFormatsClose={() => targets.setFormatsTarget(null)}
        checksTarget={targets.checksTarget}
        onChecksClose={() => targets.setChecksTarget(null)}
        aiTarget={targets.aiTarget}
        onAiClose={() => targets.setAiTarget(null)}
        keysTarget={targets.keysTarget}
        onKeysClose={() => targets.setKeysTarget(null)}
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
      resources={data.resources.data?.data ?? null}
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
function SaveWarningsBanner({
  warnings,
  onDismiss,
}: {
  warnings: string[];
  onDismiss: () => void;
}) {
  if (!warnings.length) return null;
  const syncFailed = warnings.some((item) => item.includes('集合同步失败'));
  return (
    <Alert
      tone="warn"
      title={syncFailed ? '配置保存成功，部分同步未完成' : '配置保存成功，有提醒'}
      className="mb-2"
      actions={
        <button
          type="button"
          aria-label="关闭保存提醒"
          className="inline-flex size-10 items-center justify-center rounded-sm text-muted hover:text-text"
          onClick={onDismiss}
        >
          <X aria-hidden className="size-4" />
        </button>
      }
    >
      <ul className="list-disc pl-4">
        {warnings.map((item, index) => (
          <li key={`${item}-${index}`} className="break-words">
            {item}
          </li>
        ))}
      </ul>
    </Alert>
  );
}

function AggregateVersionLayer({ versions }: { versions: VersionDialogRequestState }) {
  const request = versions.request;
  return (
    <AggregateVersionDialog
      open={Boolean(request)}
      onOpenChange={(open) => {
        if (!open) versions.close();
      }}
      scope={request?.scope ?? 'aggregate'}
      target={request?.target ?? null}
      draftDirty={request?.draftDirty}
      onRestored={versions.onRestored}
    />
  );
}

function AggregatesFooter({ onOpenSubscriptions }: { onOpenSubscriptions: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border-soft pt-3">
      <span className="text-meta text-muted">代理订阅与 Sub-Store 引擎</span>
      <ManageSubscriptionsButton onOpen={onOpenSubscriptions} />
    </div>
  );
}

function aggregateGridProps(args: {
  data: AggregatesData;
  targets: AggregatesTargets;
  mutations: AggregatesMutations;
  mcpMutations: McpMutations;
  onVersions: (aggregate: Aggregate) => void;
  onMcpVersions: (aggregation: McpAggregationView) => void;
}) {
  const { data, targets, mutations, mcpMutations } = args;
  return {
    aggregates: data.filtered,
    mcpAggregations: data.filteredMcp,
    kind: data.kind,
    search: data.search,
    loading: data.aggregates.isPending,
    error: data.aggregates.error,
    mcpLoading: data.mcpAggregations.isPending,
    mcpError: data.mcpAggregations.error,
    mcpWarning: data.mcpWarning,
    resources: data.resources.data?.data ?? null,
    resourcesState: data.resourcesState,
    now: data.expiryNow,
    togglingId: mutations.togglingId,
    mcpTogglingId: mcpMutations.togglingId,
    checkingId: mcpMutations.checkingId,
    pagination: data.pagination,
    onPageChange: data.setPage,
    onRetry: () => void data.aggregates.refetch(),
    onRetryMcp: () => void data.mcpAggregations.refetch(),
    onClearFilters: data.clearFilters,
    onEdit: targets.openEditor,
    onFormats: targets.setFormatsTarget,
    // 测速入口：打开订阅链接弹窗（弹窗内触发，02-ui §4 流程 1）。
    onSpeedTest: targets.setFormatsTarget,
    onTvboxCheck: targets.setChecksTarget,
    onAiInfo: targets.setAiTarget,
    onKeys: targets.setKeysTarget,
    onVersions: args.onVersions,
    onDelete: targets.setDeleteTarget,
    onToggle: (aggregate: Aggregate, enabled: boolean) => void mutations.toggle(aggregate, enabled),
    onMcpEdit: (aggregation: McpAggregationView) => targets.openMcpEditor(aggregation),
    onMcpDelete: targets.setMcpDeleteTarget,
    onMcpCheck: (aggregation: McpAggregationView) => mcpMutations.checkMutation.mutate(aggregation),
    onMcpToggle: (aggregation: McpAggregationView, enabled: boolean) =>
      mcpMutations.toggleMutation.mutate({ id: aggregation.id, enabled }),
    onMcpVersions: args.onMcpVersions,
  };
}

function aggregatesMain({
  data,
  targets,
  mutations,
  mcpMutations,
  onCreate,
  saveWarnings,
  onDismissSaveWarnings,
  onVersions,
  onMcpVersions,
}: {
  data: AggregatesData;
  targets: AggregatesTargets;
  mutations: AggregatesMutations;
  mcpMutations: McpMutations;
  onCreate: () => void;
  saveWarnings: string[];
  onDismissSaveWarnings: () => void;
  onVersions: (aggregate: Aggregate) => void;
  onMcpVersions: (aggregation: McpAggregationView) => void;
}) {
  return (
    <div className="flex flex-col">
      {aggregatesToolbar({ data, onCreate })}
      <SaveWarningsBanner warnings={saveWarnings} onDismiss={onDismissSaveWarnings} />
      <AggregateGrid
        {...aggregateGridProps({
          data,
          targets,
          mutations,
          mcpMutations,
          onVersions,
          onMcpVersions,
        })}
      />
    </div>
  );
}

function openAggregateCreate(
  kind: AggregatesData['kind'],
  createTriggerRef: { current: HTMLElement | null },
  setTypePickerOpen: (open: boolean) => void,
  targets: AggregatesTargets,
): void {
  if (kind === 'all') {
    createTriggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setTypePickerOpen(true);
    return;
  }
  if (kind === 'mcp') {
    targets.openMcpEditor(null);
    return;
  }
  targets.openEditor(null, kind);
}

export default function AggregatesPage() {
  const queryClient = useQueryClient();
  const data = useAggregatesData();
  const targets = useAggregateTargets();
  const versions = useVersionDialogRequest(() => {
    targets.setEditorOpen(false);
  });
  const [typePickerOpen, setTypePickerOpen] = useState(false);
  const [saveWarnings, setSaveWarnings] = useState<string[]>([]);
  const onEditorSaved = (aggregate?: unknown, warnings?: string[]) => {
    setSaveWarnings(Array.isArray(warnings) ? warnings : []);
    if (aggregate && typeof aggregate === 'object' && 'id' in aggregate) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.aggregates });
    }
  };
  const createTriggerRef = useRef<HTMLElement | null>(null);
  const mutations = useAggregateMutations(
    () => queryClient.invalidateQueries({ queryKey: queryKeys.aggregates }),
    targets.deleteTarget,
    targets.setDeleteTarget,
  );
  const mcpMutations = useMcpAggregationMutations(() => targets.setMcpDeleteTarget(null));
  const openCreate = () =>
    openAggregateCreate(data.kind, createTriggerRef, setTypePickerOpen, targets);
  return (
    <div data-testid="page-aggregates" className="flex flex-col gap-3">
      {aggregatesMain({
        data,
        targets,
        mutations,
        mcpMutations,
        onCreate: openCreate,
        saveWarnings,
        onDismissSaveWarnings: () => setSaveWarnings([]),
        onVersions: versions.openAggregate,
        onMcpVersions: versions.openMcp,
      })}
      <AggregateTypePicker
        open={typePickerOpen}
        onOpenChange={setTypePickerOpen}
        onSelect={(kind) => {
          setTypePickerOpen(false);
          targets.openEditor(null, kind, createTriggerRef.current);
        }}
      />
      <AggregatesFooter onOpenSubscriptions={() => targets.setSubscriptionsOpen(true)} />
      <AggregatesPageDialogs
        data={data}
        targets={targets}
        mutations={mutations}
        mcpMutations={mcpMutations}
        onEditorSaved={onEditorSaved}
        onEditorVersions={versions.openEditor}
      />
      <AggregateVersionLayer versions={versions} />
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
