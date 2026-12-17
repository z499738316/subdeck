import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { ListPagination } from '@/components/common/list-pagination';
import { LoadingState } from '@/components/common/loading-state';
import { VersionListRow } from './version-list-row';
import type { VersionListData, VersionMeta, VersionSelection } from './version-model';

function selectionHint(selection: VersionSelection[]): string | null {
  if (selection.length === 1) return `查看 v${selection[0].versionNo}`;
  if (selection.length === 2) {
    return `对比 v${selection[0].versionNo} → v${selection[1].versionNo}`;
  }
  return null;
}

function VersionListOverview({
  data,
  selection,
  busy,
  onClearSelection,
}: {
  data: VersionListData;
  selection: VersionSelection[];
  busy: boolean;
  onClearSelection: () => void;
}) {
  const current = data.currentVersionNo ?? '—';
  const hint = selectionHint(selection);
  return (
    <div className="flex flex-col gap-1.5 text-meta text-muted" data-testid="version-list-overview">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="min-w-0 break-words tabular-nums">
          当前 v{current} · 共 {data.total} 个
        </span>
        <span className="min-w-0 break-words tabular-nums">
          保留 {data.retentionCount ?? '—'} 个 / {data.retentionDays ?? '—'} 天
        </span>
      </div>
      {hint ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-text-soft">{hint}</span>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={onClearSelection}
            data-testid="version-clear-selection"
          >
            清空选择
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function VersionListStates({
  isPending,
  isError,
  error,
  onRetry,
}: {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
}) {
  if (isPending) return <LoadingState variant="table" rows={5} label="正在读取版本历史" />;
  if (isError) {
    return <ErrorState compact title="版本历史读取失败" error={error} onRetry={onRetry} />;
  }
  return null;
}

function VersionRows({
  data,
  selection,
  busy,
  hasCurrent,
  revisionReady,
  revisionLoading,
  onToggle,
  onView,
  onCompareCurrent,
  onRestore,
}: {
  data: VersionListData;
  selection: VersionSelection[];
  busy: boolean;
  hasCurrent: boolean;
  revisionReady: boolean;
  revisionLoading: boolean;
  onToggle: (version: VersionMeta) => void;
  onView: (version: VersionMeta) => void;
  onCompareCurrent: (version: VersionMeta) => void;
  onRestore: (version: VersionMeta) => void;
}) {
  const maxed = selection.length >= 2;
  return (
    <ul className="flex flex-col gap-2">
      {data.items.map((version) => (
        <VersionListRow
          key={version.id}
          version={version}
          selected={selection.some((item) => item.id === version.id)}
          maxed={maxed}
          busy={busy}
          hasCurrent={hasCurrent}
          revisionReady={revisionReady}
          revisionLoading={revisionLoading}
          onToggle={onToggle}
          onView={onView}
          onCompareCurrent={onCompareCurrent}
          onRestore={onRestore}
        />
      ))}
    </ul>
  );
}

function VersionListEmpty() {
  return (
    <EmptyState
      compact
      title="暂无历史版本"
      description="保存配置或内容变化后生成 v1；历史数据不补造版本。"
    />
  );
}

function VersionListHeader({
  data,
  isPending,
  isError,
  selection,
  busy,
  revisionLoading,
  onClearSelection,
}: {
  data: VersionListData | null;
  isPending: boolean;
  isError: boolean;
  selection: VersionSelection[];
  busy: boolean;
  revisionLoading: boolean;
  onClearSelection: () => void;
}) {
  if (isPending || isError) {
    return revisionLoading ? (
      <p role="status" className="text-meta text-warn">
        正在读取当前修订
      </p>
    ) : null;
  }
  if (!data) return null;
  return (
    <>
      {revisionLoading ? (
        <p role="status" className="text-meta text-warn">
          正在读取当前修订
        </p>
      ) : null}
      <VersionListOverview
        data={data}
        selection={selection}
        busy={busy}
        onClearSelection={onClearSelection}
      />
    </>
  );
}

export interface VersionListPaneProps {
  data: VersionListData | null;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  page: number;
  selection: VersionSelection[];
  busy: boolean;
  hasCurrent: boolean;
  revisionReady: boolean;
  revisionLoading: boolean;
  onRetry: () => void;
  onPageChange: (page: number) => void;
  onClearSelection: () => void;
  onToggle: (version: VersionMeta) => void;
  onView: (version: VersionMeta) => void;
  onCompareCurrent: (version: VersionMeta) => void;
  onRestore: (version: VersionMeta) => void;
}

export function VersionListPane(props: VersionListPaneProps) {
  const { data, busy } = props;
  const ready = Boolean(data && !props.isPending && !props.isError);
  if (ready && data && !data.items.length) return <VersionListEmpty />;
  return (
    <section
      aria-label="版本历史列表"
      aria-busy={busy || undefined}
      className="flex min-w-0 flex-col gap-3"
    >
      <VersionListHeader
        data={data}
        isPending={props.isPending}
        isError={props.isError}
        selection={props.selection}
        busy={busy}
        revisionLoading={props.revisionLoading}
        onClearSelection={props.onClearSelection}
      />
      <VersionListStates
        isPending={props.isPending}
        isError={props.isError}
        error={props.error}
        onRetry={props.onRetry}
      />
      {ready && data && data.items.length ? (
        <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          <VersionRows
            data={data}
            selection={props.selection}
            busy={busy}
            hasCurrent={props.hasCurrent}
            revisionReady={props.revisionReady}
            revisionLoading={props.revisionLoading}
            onToggle={props.onToggle}
            onView={props.onView}
            onCompareCurrent={props.onCompareCurrent}
            onRestore={props.onRestore}
          />
          <ListPagination
            total={data.total}
            page={props.page}
            pageSize={20}
            pageCount={data.totalPages || Math.max(1, Math.ceil(data.total / 20))}
            unit="个"
            onPageChange={props.onPageChange}
          />
        </fieldset>
      ) : null}
    </section>
  );
}
