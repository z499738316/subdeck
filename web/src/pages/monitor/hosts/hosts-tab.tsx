import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { HostItem } from '../monitor-types';
import { HostsContent, type HostsContentMode } from './hosts-content';
import { HostsActionLayer, HostsFormLayer } from './hosts-dialogs';
import { HostsRefreshBanner } from './hosts-refresh-banner';
import { HostsSummaryCards, type HostsSummaryState } from './hosts-summary-cards';
import { HostsToolbar } from './hosts-toolbar';
import { MonitorWidgets } from '../widgets/monitor-widgets';
import type { HostCardActions } from './host-card';
import { hostGroupOptions } from './hosts-model';
import { hasHostFilters, useHostsUrlState } from './hosts-url-state';
import { useHostCopyActions } from './use-host-copy-actions';
import { useHostHistory } from './use-host-history';
import { useHostsData, type HostsDataState } from './use-hosts-data';
import {
  updateHostCache,
  useHostsAccess,
  useHostsDelete,
  useHostsForm,
  useHostsRotate,
} from './use-hosts-actions';

function summaryStateOf(data: HostsDataState): HostsSummaryState {
  if (data.isFirstLoading) return 'loading';
  if (data.isFirstError) return 'error';
  if (data.isRefreshError) return 'stale';
  return data.summary && data.summary.total === 0 ? 'empty' : 'ready';
}

function contentModeOf(
  data: HostsDataState,
  filtersActive: boolean,
  outOfRange: boolean,
): HostsContentMode {
  if (data.isPending || outOfRange) return 'loading';
  if (data.isFirstError) return 'error';
  const allTotal = data.summary?.total ?? 0;
  const filteredTotal = data.pagination?.total ?? 0;
  if (filtersActive && filteredTotal === 0) return 'filtered-empty';
  if (allTotal === 0) return 'empty';
  return filteredTotal === 0 ? 'filtered-empty' : 'ready';
}

function pageCountOf(pagination: HostsDataState['pagination']): number {
  if (!pagination) return 1;
  return Number.isFinite(pagination.totalPages) ? Math.max(1, pagination.totalPages) : 1;
}

/**
 * 越界页恢复：成功响应页 > totalPages 时 replace 到末页；total=0 时删除 page。
 * total=0 且 page>1 在 URL 清理完成前按越界/加载处理，避免先闪瞬时空态再卸载。
 */
function usePageRecovery(data: HostsDataState, url: ReturnType<typeof useHostsUrlState>): boolean {
  const pagination = data.pagination;
  const page = url.state.page;
  const replace = url.replace;
  useEffect(() => {
    if (!pagination) return;
    const totalPages = pageCountOf(pagination);
    if (pagination.total > 0 && page > totalPages) replace({ page: totalPages });
    else if (pagination.total === 0 && page > 1) replace({ page: 1 });
  }, [pagination, page, replace]);
  if (!pagination) return false;
  return (
    (pagination.total > 0 && page > pageCountOf(pagination)) || (pagination.total === 0 && page > 1)
  );
}

interface HostsTabTopProps {
  active: boolean;
  data: HostsDataState;
  url: ReturnType<typeof useHostsUrlState>;
  groups: string[];
  filtersActive: boolean;
  outOfRange: boolean;
  createButtonRef: RefObject<HTMLButtonElement | null>;
  onCreate: () => void;
}

function HostsTabTop({
  active,
  data,
  url,
  groups,
  filtersActive,
  outOfRange,
  createButtonRef,
  onCreate,
}: HostsTabTopProps) {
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
      <MonitorWidgets active={active} />
      <HostsToolbar
        query={url.state.q}
        group={url.state.group}
        status={url.state.status}
        tag={url.state.tag}
        expiry={url.state.expiry}
        sort={url.state.sort}
        groups={groups}
        tags={data.tags}
        filtersActive={filtersActive}
        filteredTotal={data.pagination?.total ?? null}
        allTotal={data.summary?.total ?? null}
        loading={data.isPending || outOfRange}
        disabled={data.isPending || data.isFirstError || (data.summary?.total ?? 0) === 0}
        refreshing={data.refreshing}
        onCreate={onCreate}
        onQueryChange={url.setQuery}
        onGroupChange={url.setGroup}
        onStatusChange={url.setStatus}
        onTagChange={url.setTag}
        onExpiryChange={url.setExpiry}
        onSortChange={url.setSort}
        onClearFilters={url.clearFilters}
        onRefresh={() => void data.refresh()}
        createButtonRef={createButtonRef}
      />
    </>
  );
}

interface HostsTabViewProps {
  active: boolean;
  data: HostsDataState;
  url: ReturnType<typeof useHostsUrlState>;
  groups: string[];
  filtersActive: boolean;
  outOfRange: boolean;
  actions: HostCardActions;
  form: ReturnType<typeof useHostsForm>;
  access: ReturnType<typeof useHostsAccess>;
  rotate: ReturnType<typeof useHostsRotate>;
  remove: ReturnType<typeof useHostsDelete>;
  copy: ReturnType<typeof useHostCopyActions>;
  createButtonRef: RefObject<HTMLButtonElement | null>;
  onHostChanged: (host: HostItem) => void;
}

function HostsTabView(props: HostsTabViewProps) {
  const { data, url } = props;
  return (
    <div data-testid="hosts-tab" className="flex min-w-0 flex-col gap-4">
      <HostsTabTop
        active={props.active}
        data={data}
        url={url}
        groups={props.groups}
        filtersActive={props.filtersActive}
        outOfRange={props.outOfRange}
        createButtonRef={props.createButtonRef}
        onCreate={props.form.openCreate}
      />
      <HostsContent
        mode={contentModeOf(data, props.filtersActive, props.outOfRange)}
        hosts={data.hosts}
        pagination={data.pagination}
        actions={props.actions}
        latestVersion={data.agentLatestVersion}
        copyingIds={props.copy.copyingIds}
        copiedId={props.copy.copiedId}
        onRetry={() => void data.refresh()}
        onClearFilters={url.clearFilters}
        onPageChange={url.setPage}
      />
      <HostsFormLayer
        form={props.form}
        access={props.access}
        hosts={data.hosts}
        latestVersion={data.agentLatestVersion}
        onCloseAccess={() => void data.refresh()}
        onRotate={props.rotate.openRotate}
        onHostChanged={props.onHostChanged}
      />
      <HostsActionLayer rotate={props.rotate} remove={props.remove} copy={props.copy} />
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

/** 主机 tab：查询/URL/汇总/工具条/卡片网格/分页/对话框编排（02-ui §2.4）。 */
export default function HostsTab({ active }: { active: boolean }) {
  const url = useHostsUrlState();
  const data = useHostsData(active, url.state);
  const queryClient = useQueryClient();
  const createButtonRef = useRef<HTMLButtonElement>(null);
  const outOfRange = usePageRecovery(data, url);
  const hosts = data.hosts;
  const groups = data.groups.length ? data.groups : hostGroupOptions(hosts);
  const filtersActive = hasHostFilters(url.state);
  const access = useHostsAccess();
  const form = useHostsForm({
    group: url.state.group,
    total: data.pagination?.total ?? 0,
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
    total: data.summary?.total ?? 0,
    refresh: data.refresh,
    onDeletedLast: () => createButtonRef.current?.focus(),
  });
  const copy = useHostCopyActions();
  const history = useHostHistory(hosts);
  const actions = hostCardActions(copy, access, form, rotate, remove, history.openHistory);
  const onHostChanged = (host: HostItem) => {
    updateHostCache(queryClient, host);
    void data.refresh();
  };
  return (
    <>
      <HostsTabView
        active={active}
        data={data}
        url={url}
        groups={groups}
        filtersActive={filtersActive}
        outOfRange={outOfRange}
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
