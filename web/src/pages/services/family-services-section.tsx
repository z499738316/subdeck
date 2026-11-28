import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { SectionPanel } from '@/components/common/section-panel';
import { FamilyHistoryDialog } from './family-history-dialog';
import { FamilyServiceDialog } from './family-service-dialog';
import { FamilyServiceList, type FamilyServiceActions } from './family-service-list';
import { FamilyToolbar } from './family-toolbar';
import {
  useFamilyData,
  useFamilyDialogs,
  useFamilyMutations,
  type useFamilyDialogsResult,
} from './family-state';
import { StatusPagePanel } from './status-page-panel';
import { useCheckAllCooldown } from './use-check-all-cooldown';
import { familySummaryMeta, type FamilyServiceRow } from './services-model';

function FamilyStatusPagePanel({ data }: { data: ReturnType<typeof useFamilyData> }) {
  return (
    <StatusPagePanel
      statusPage={data.statusQuery.data ? data.summary.statusPage : data.list.statusPage}
      loading={data.statusQuery.isPending}
      error={data.statusQuery.isError ? data.statusQuery.error : null}
      onRetry={() => void data.statusQuery.refetch()}
    />
  );
}

function FamilyReadouts({
  ready,
  summary,
}: {
  ready: boolean;
  summary: ReturnType<typeof useFamilyData>['summary'];
}) {
  const items = [
    { key: 'total', label: '家庭服务', value: summary.total, tone: 'text-text' },
    { key: 'online', label: '在线', value: summary.counts.online, tone: 'text-success' },
    {
      key: 'error',
      label: '异常',
      value: summary.counts.error,
      hint: `离线 ${summary.counts.offline}`,
      tone: 'text-danger',
    },
    { key: 'disabled', label: '停用', value: summary.counts.disabled, tone: 'text-text' },
  ];
  return (
    <dl
      aria-label="家庭服务读数"
      className="mb-4 grid grid-cols-2 gap-px overflow-hidden rounded-sm border border-border-soft bg-border-soft lg:grid-cols-4"
    >
      {items.map((item) => (
        <div key={item.key} className="min-w-0 bg-surface p-3">
          <dt className="truncate text-hint text-muted">{item.label}</dt>
          <dd
            className={`mt-1 truncate font-mono text-[28px] font-semibold leading-[1.1] tabular-nums lg:text-[32px] ${item.tone}`}
          >
            {ready ? item.value : '—'}
          </dd>
          {item.hint && ready ? (
            <dd className="mt-0.5 truncate text-hint text-dim">{item.hint}</dd>
          ) : null}
        </div>
      ))}
    </dl>
  );
}

export function FamilyServicesSection() {
  const data = useFamilyData();
  const dialogs = useFamilyDialogs();
  const cooldown = useCheckAllCooldown();
  const mutations = useFamilyMutations(data.refresh, cooldown);
  const { updateMutation, checkMutation, checkAllMutation, probeMutation, deleteMutation } =
    mutations;

  const actions: FamilyServiceActions = {
    onCheck: (service) => checkMutation.mutate(service),
    onHistory: dialogs.setHistoryTarget,
    onEdit: dialogs.openEditor,
    onDelete: dialogs.setDeleteTarget,
    onToggle: (service, enabled) => updateMutation.mutate({ service, enabled }),
    onCreate: () => dialogs.openEditor(null),
    onRetry: () => {
      void data.listQuery.refetch();
      void data.statusQuery.refetch();
    },
  };
  const probeEnabled = data.statusQuery.data ? data.summary.probeEnabled : data.list.probeEnabled;
  const checkingId = checkMutation.isPending ? (checkMutation.variables?.id ?? null) : null;
  const togglingId = updateMutation.isPending
    ? (updateMutation.variables?.service.id ?? null)
    : null;

  const summaryReady = Boolean(data.statusQuery.data);
  const summary = data.summary;
  return (
    <div className="flex flex-col gap-6" data-testid="family-services">
      <SectionPanel title="家庭服务" meta={familySummaryMeta(summary)}>
        <FamilyToolbar
          probeEnabled={probeEnabled}
          probePending={probeMutation.isPending}
          checkingAll={checkAllMutation.isPending}
          cooldownRemaining={cooldown.remaining}
          onProbeChange={(enabled) => probeMutation.mutate(enabled)}
          onCheckAll={() => checkAllMutation.mutate()}
          onCreate={() => dialogs.openEditor(null)}
        />
        <FamilyReadouts ready={summaryReady} summary={summary} />
        <FamilyServiceList
          items={data.list.items}
          loading={data.listQuery.isPending}
          error={data.listQuery.isError ? data.listQuery.error : null}
          checkingId={checkingId}
          togglingId={togglingId}
          actions={actions}
        />
      </SectionPanel>
      <FamilyStatusPagePanel data={data} />
      <FamilyOverlays
        dialogs={dialogs}
        deleting={deleteMutation.isPending}
        onSaved={() => void data.refresh()}
        onDelete={(service: FamilyServiceRow) => deleteMutation.mutate(service)}
      />
    </div>
  );
}

function FamilyOverlays({
  dialogs,
  deleting,
  onSaved,
  onDelete,
}: {
  dialogs: useFamilyDialogsResult;
  deleting: boolean;
  onSaved: () => void;
  onDelete: (service: FamilyServiceRow) => void;
}) {
  return (
    <>
      <FamilyServiceDialog
        open={dialogs.editorOpen}
        onOpenChange={dialogs.closeEditor}
        service={dialogs.editing}
        onSaved={onSaved}
      />
      <FamilyHistoryDialog
        open={Boolean(dialogs.historyTarget)}
        onOpenChange={(open) => {
          if (!open) dialogs.setHistoryTarget(null);
        }}
        service={dialogs.historyTarget}
      />
      <ConfirmDialog
        open={Boolean(dialogs.deleteTarget)}
        onOpenChange={(open) => {
          if (!open) dialogs.setDeleteTarget(null);
        }}
        title={`删除「${dialogs.deleteTarget?.name || ''}」？`}
        description="服务的检查历史会一并删除，公开状态页会立即更新；此操作不可恢复。"
        tone="danger"
        confirmLabel="删除服务"
        requireCheckbox="我了解检查历史会一并删除且不可恢复"
        loading={deleting}
        onConfirm={() => {
          if (dialogs.deleteTarget) onDelete(dialogs.deleteTarget);
          dialogs.setDeleteTarget(null);
        }}
      />
    </>
  );
}
