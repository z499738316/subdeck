import { useRef } from 'react';
import type { RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { HostItem } from '../monitor-types';
import { HostsContent, type HostsContentMode } from './hosts-content';
import { HostsActionLayer, HostsFormLayer } from './hosts-dialogs';
import { HostsRefreshBanner } from './hosts-refresh-banner';
import { HostsSummaryCards, type HostsSummaryState } from './hosts-summary-cards';
import { HostsToolbar } from './hosts-toolbar';
import type { HostCardActions } from './host-card';
import { useHostCopyActions } from './use-host-copy-actions';
import { useHostHistory } from './use-host-history';
import { useHostsData, type HostsDataState } from './use-hosts-data';
import { useHostsUrlState } from './hosts-url-state';
import {
  updateHostCache,
  useHostsAccess,
  useHostsDelete,
  useHostsFiltering,
  useHostsForm,
  useHostsRotate,
} from './use-hosts-actions';

function summaryStateOf(data: HostsDataState): HostsSummaryState {
  if (data.isFirstLoading) return 'loading';
  if (data.isFirstError) return 'error';
  if (data.isRefreshError) return 'stale';
  return data.summary && data.summary.total === 0 ? 'empty' : 'ready';
}

function contentModeOf(data: HostsDataState, visible: number): HostsContentMode {
  if (data.isFirstLoading) return 'loading';
  if (data.isFirstError) return 'error';
  if ((data.summary?.total ?? 0) === 0) return 'empty';
  return visible === 0 ? 'filtered-empty' : 'ready';
}

function HostsTabTop({
  data,
  url,
  groups,
  visibleCount,
  createButtonRef,
  onCreate,
}: {
  data: HostsDataState;
  url: ReturnType<typeof useHostsUrlState>;
  groups: string[];
  visibleCount: number;
  createButtonRef: RefObject<HTMLButtonElement | null>;
  onCreate: () => void;
}) {
  const filtersActive = Boolean(url.state.q.trim() || url.state.group || url.state.status);
  return (
    <>
      {data.isRefreshError ? (
        <HostsRefreshBanner
          lastSuccessAt={data.lastSuccessAt}
          retrying={data.refreshing}
          onRetry={() => void data.refresh()}
        />
      ) : null}
      <HostsSummaryCards state={summaryStateOf(data)} summary={data.summary} />
      <HostsToolbar
        query={url.state.q}
        group={url.state.group}
        status={url.state.status}
        sort={url.state.sort}
        groups={groups}
        filtersActive={filtersActive}
        visibleCount={visibleCount}
        totalCount={data.summary?.total ?? data.hosts.length}
        disabled={data.isFirstLoading || data.isFirstError || (data.summary?.total ?? 0) === 0}
        refreshing={data.refreshing}
        onCreate={onCreate}
        onQueryChange={url.setQuery}
        onGroupChange={url.setGroup}
        onStatusChange={url.setStatus}
        onSortChange={url.setSort}
        onRefresh={() => void data.refresh()}
        createButtonRef={createButtonRef}
      />
    </>
  );
}

function HostsTabView({
  data,
  url,
  groups,
  hosts,
  actions,
  form,
  access,
  rotate,
  remove,
  copy,
  createButtonRef,
  onHostChanged,
}: {
  data: HostsDataState;
  url: ReturnType<typeof useHostsUrlState>;
  groups: string[];
  hosts: HostItem[];
  actions: HostCardActions;
  form: ReturnType<typeof useHostsForm>;
  access: ReturnType<typeof useHostsAccess>;
  rotate: ReturnType<typeof useHostsRotate>;
  remove: ReturnType<typeof useHostsDelete>;
  copy: ReturnType<typeof useHostCopyActions>;
  createButtonRef: RefObject<HTMLButtonElement | null>;
  onHostChanged: (host: HostItem) => void;
}) {
  return (
    <div data-testid="hosts-tab" className="flex min-w-0 flex-col gap-4">
      <HostsTabTop
        data={data}
        url={url}
        groups={groups}
        visibleCount={hosts.length}
        createButtonRef={createButtonRef}
        onCreate={form.openCreate}
      />
      <HostsContent
        mode={contentModeOf(data, hosts.length)}
        hosts={hosts}
        actions={actions}
        latestVersion={data.agentLatestVersion}
        copyingIds={copy.copyingIds}
        copiedId={copy.copiedId}
        onRetry={() => void data.refresh()}
        onClearFilters={url.clearFilters}
      />
      <HostsFormLayer
        form={form}
        access={access}
        hosts={data.hosts}
        latestVersion={data.agentLatestVersion}
        onCloseAccess={() => void data.refresh()}
        onRotate={rotate.openRotate}
        onHostChanged={onHostChanged}
      />
      <HostsActionLayer rotate={rotate} remove={remove} copy={copy} />
    </div>
  );
}

function hostCardActions(
  copy: ReturnType<typeof useHostCopyActions>,
  access: ReturnType<typeof useHostsAccess>,
  form: ReturnType<typeof useHostsForm>,
  rotate: ReturnType<typeof useHostsRotate>,
  remove: ReturnType<typeof useHostsDelete>,
  openHistory: (host: HostItem) => void,
): HostCardActions {
  return {
    onCopyShort: copy.requestShortCopy,
    onCopyFull: copy.requestFullCopy,
    onAccess: access.openAccess,
    onHistory: openHistory,
    onEdit: form.openEdit,
    onRotate: rotate.openRotate,
    onDelete: remove.openDelete,
  };
}

/** 主机 tab：查询/URL/汇总/工具条/卡片网格/对话框编排（02-ui §5）。 */
export default function HostsTab({ active }: { active: boolean }) {
  const data = useHostsData(active);
  const url = useHostsUrlState();
  const queryClient = useQueryClient();
  const createButtonRef = useRef<HTMLButtonElement>(null);
  const { sorted, groups } = useHostsFiltering(data.hosts, url.state);
  const access = useHostsAccess();
  const form = useHostsForm({
    hosts: data.hosts,
    group: url.state.group,
    refresh: data.refresh,
    queryClient,
    onCreated: access.openAccess,
    onGroupGone: () => url.replace({ group: '' }),
  });
  const rotate = useHostsRotate({
    refresh: data.refresh,
    queryClient,
    onRotated: access.openAccess,
  });
  const remove = useHostsDelete({
    total: data.hosts.length,
    refresh: data.refresh,
    onDeletedLast: () => createButtonRef.current?.focus(),
  });
  const copy = useHostCopyActions();
  const history = useHostHistory(data.hosts);
  const actions = hostCardActions(copy, access, form, rotate, remove, history.openHistory);
  const onHostChanged = (host: HostItem) => {
    updateHostCache(queryClient, host);
    void data.refresh();
  };
  return (
    <>
      <HostsTabView
        data={data}
        url={url}
        groups={groups}
        hosts={sorted}
        actions={actions}
        form={form}
        access={access}
        rotate={rotate}
        remove={remove}
        copy={copy}
        createButtonRef={createButtonRef}
        onHostChanged={onHostChanged}
      />
      {history.element}
    </>
  );
}
