import { useQueryClient } from '@tanstack/react-query';
import type { JsonObject } from '@/lib/api-types';
import { queryKeys } from '@/lib/query-keys';
import { AggregateToolbar } from './aggregate-toolbar';
import { AggregateGrid } from './aggregate-grid';
import { AggregateDialogs } from './aggregate-dialogs';
import {
  useAggregateMutations,
  useAggregateTargets,
  useAggregatesData,
} from './use-aggregates-page';

export default function AggregatesPage() {
  const queryClient = useQueryClient();
  const data = useAggregatesData();
  const targets = useAggregateTargets();
  const mutations = useAggregateMutations(
    () => queryClient.invalidateQueries({ queryKey: queryKeys.aggregates }),
    targets.deleteTarget,
    targets.setDeleteTarget,
  );
  return (
    <div data-testid="page-aggregates" className="flex flex-col gap-3">
      <div className="flex flex-col">
        <AggregateToolbar
          kind={data.kind}
          counts={data.counts}
          totals={data.totals}
          search={data.search}
          refreshing={data.aggregates.isFetching}
          onKindChange={data.setKind}
          onSearchChange={data.setSearch}
          onRefresh={data.refreshAll}
          onCreate={() => targets.openEditor(null)}
        />
        <AggregateGrid
          aggregates={data.filtered}
          kind={data.kind}
          search={data.search}
          loading={data.aggregates.isPending}
          error={data.aggregates.error}
          togglingId={mutations.togglingId}
          onRetry={() => void data.aggregates.refetch()}
          onEdit={targets.openEditor}
          onWizard={targets.setWizardTarget}
          onFormats={targets.setFormatsTarget}
          onTvboxCheck={targets.setChecksTarget}
          onAiInfo={targets.setAiTarget}
          onDelete={targets.setDeleteTarget}
          onToggle={(aggregate, enabled) => void mutations.toggle(aggregate, enabled)}
          onCreate={() => targets.openEditor(null)}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border-soft pt-3">
        <span className="text-meta text-muted">代理订阅与 Sub-Store 引擎</span>
        <button
          type="button"
          className="text-label text-accent underline-offset-4 hover:underline"
          onClick={() => targets.setSubscriptionsOpen(true)}
        >
          管理订阅、密钥与体检
        </button>
      </div>
      <AggregateDialogs
        editorOpen={targets.editorOpen}
        onEditorOpenChange={targets.setEditorOpen}
        returnFocusRef={targets.returnFocusRef}
        editing={targets.editing}
        resources={data.resources.data?.items || []}
        subscriptions={(data.subscriptions.data?.items || []) as JsonObject[]}
        overview={data.overview.data}
        onSaved={() => void queryClient.invalidateQueries({ queryKey: queryKeys.aggregates })}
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
    </div>
  );
}
