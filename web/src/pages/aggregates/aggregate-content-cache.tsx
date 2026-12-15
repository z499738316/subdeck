import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  Aggregate,
  AggregateContentCacheEntry,
  RuleFormat,
} from '@/pages/aggregates/aggregate-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { formatBytes, formatDateTime, formatRelative } from '@/lib/format';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { EmptyState } from '@/components/common/empty-state';
import { InlineError } from '@/components/common/inline-error';
import { useAggregateDetailQuery } from './aggregate-detail-query';

const LONG_ERROR_THRESHOLD = 40;
const SECTION_TITLE_ID = 'aggregate-content-cache-title';

function formatLabel(formatId: string, formats: RuleFormat[]): string {
  return formats.find((format) => format.id === formatId)?.label || formatId;
}

function isLongError(text: string): boolean {
  return text.length > LONG_ERROR_THRESHOLD || text.includes('\n');
}

function CacheRowMeta({ entry, now }: { entry: AggregateContentCacheEntry; now: number }) {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-meta">
      <time className="text-muted" dateTime={entry.cachedAt} title={formatDateTime(entry.cachedAt)}>
        缓存于 {formatRelative(entry.cachedAt, now)}
      </time>
      {entry.lastFailedAt ? (
        <time
          className="text-warn"
          dateTime={entry.lastFailedAt}
          title={formatDateTime(entry.lastFailedAt)}
        >
          上次失败 {formatRelative(entry.lastFailedAt, now)}
        </time>
      ) : null}
    </div>
  );
}

function CacheErrorBlock({ formatId, message }: { formatId: string; message: string }) {
  const [expanded, setExpanded] = React.useState(false);
  const errorId = `aggregate-content-cache-error-${formatId}`;
  return (
    <div className="mt-1.5 border-l-2 border-danger/40 pl-2 text-meta text-danger">
      <div
        id={errorId}
        className={cn('break-words whitespace-pre-wrap', !expanded && 'line-clamp-2')}
      >
        上次错误：{message}
      </div>
      {isLongError(message) ? (
        <Button
          variant="ghost"
          size="sm"
          className="mt-1 h-10 px-2 text-danger max-lg:h-11"
          aria-expanded={expanded}
          aria-controls={errorId}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? '收起' : '展开'}
        </Button>
      ) : null}
    </div>
  );
}

function CacheRow({
  entry,
  label,
  now,
}: {
  entry: AggregateContentCacheEntry;
  label: string;
  now: number;
}) {
  return (
    <li className="rounded-sm border border-border-soft bg-surface-sunken px-2.5 py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="min-w-0 break-words text-body font-medium text-text">{label}</span>
        <span
          className="font-mono text-meta tabular-nums text-text-soft"
          title={`${entry.bytes} B`}
        >
          {formatBytes(entry.bytes)}
        </span>
      </div>
      <CacheRowMeta entry={entry} now={now} />
      {entry.lastError ? (
        <CacheErrorBlock formatId={entry.formatId} message={entry.lastError} />
      ) : null}
    </li>
  );
}

function LoadingRows() {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-1">
      <span className="sr-only">正在加载内容快照</span>
      {[0, 1].map((index) => (
        <div
          key={index}
          className="rounded-sm border border-border-soft bg-surface-sunken px-3 py-2"
        >
          <div className="sd-skeleton h-3 w-24 rounded-sm bg-surface-active" />
          <div className="sd-skeleton mt-2 h-3 w-40 rounded-sm bg-surface-active" />
        </div>
      ))}
    </div>
  );
}

function CacheList({
  entries,
  formats,
  now,
}: {
  entries: AggregateContentCacheEntry[];
  formats: RuleFormat[];
  now: number;
}) {
  return (
    <ul className="flex flex-col gap-1">
      {entries.map((entry) => (
        <CacheRow
          key={entry.formatId}
          entry={entry}
          label={formatLabel(entry.formatId, formats)}
          now={now}
        />
      ))}
    </ul>
  );
}

function useContentCacheQuery(aggregateId: number) {
  return useAggregateDetailQuery(aggregateId);
}

function useClearContentCache(aggregateId: number) {
  const queryClient = useQueryClient();
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [clearError, setClearError] = React.useState('');
  const mutation = useMutation({
    mutationFn: () => api.clearAggregateContentCache(aggregateId),
    onSuccess: () => {
      queryClient.setQueryData<{ data: Aggregate }>(
        queryKeys.aggregate(aggregateId),
        (current: { data: Aggregate } | undefined) =>
          current ? { data: { ...current.data, contentCache: [] } } : current,
      );
      setConfirmOpen(false);
      setClearError('');
      toast.success('内容快照已清除');
      void queryClient.invalidateQueries({ queryKey: queryKeys.aggregate(aggregateId) });
    },
    onError: (err) => {
      const message = errorMessage(err);
      setClearError(message);
      toast.error('内容快照清除失败', message);
    },
  });
  return { confirmOpen, setConfirmOpen, clearError, setClearError, mutation };
}

function CacheSectionBody({
  query,
  entries,
  formats,
  now,
}: {
  query: ReturnType<typeof useContentCacheQuery>;
  entries: AggregateContentCacheEntry[];
  formats: RuleFormat[];
  now: number;
}) {
  if (query.isPending) return <LoadingRows />;
  if (query.isError && entries.length === 0) {
    return (
      <InlineError
        message={`内容快照加载失败：${errorMessage(query.error)}`}
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (entries.length === 0) {
    return <EmptyState compact title="暂无内容快照" description="公开链接生成成功后写入。" />;
  }
  return (
    <>
      {query.isError ? (
        <p role="status" className="mb-1 text-meta text-warn">
          刷新失败，显示上次结果。
        </p>
      ) : null}
      <CacheList entries={entries} formats={formats} now={now} />
    </>
  );
}

function CacheSectionHeader({
  unavailable,
  onClear,
  onRefresh,
  refreshing,
  triggerRef,
}: {
  unavailable: boolean;
  onClear: () => void;
  onRefresh: () => void;
  refreshing: boolean;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
        <h3 id={SECTION_TITLE_ID} className="text-body font-semibold text-text">
          内容快照
        </h3>
        <p className="text-meta text-muted">源故障时公开链接回退使用。</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          loading={refreshing}
          aria-label="刷新内容快照"
          title="重新读取快照与失败信息"
          onClick={onRefresh}
        >
          刷新
        </Button>
        <Button
          ref={triggerRef}
          variant="danger-outline"
          size="sm"
          aria-disabled={unavailable || undefined}
          className="aria-disabled:opacity-60"
          onClick={onClear}
        >
          清除内容快照
        </Button>
      </div>
    </div>
  );
}

/**
 * 订阅聚合「订阅链接」对话框内的内容快照区（2.7.0）。
 * 只展示元数据与后端脱敏的 lastError；不读取/展示正文或签名。
 */
function cacheEntriesOf(data: unknown): AggregateContentCacheEntry[] {
  const raw =
    data && typeof data === 'object' ? (data as { contentCache?: unknown }).contentCache : [];
  return (Array.isArray(raw) ? raw : []).map((item) => {
    const entry = item as Partial<AggregateContentCacheEntry>;
    return {
      formatId: String(entry.formatId || ''),
      bytes: Number(entry.bytes) || 0,
      cachedAt: String(entry.cachedAt || ''),
      lastFailedAt: entry.lastFailedAt ?? null,
      lastError: String(entry.lastError || ''),
    };
  });
}

export function AggregateContentCacheSection({
  aggregate,
  formats,
}: {
  aggregate: Aggregate;
  formats: RuleFormat[];
}) {
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const wasConfirmOpen = React.useRef(false);
  const query = useContentCacheQuery(aggregate.id);
  const { confirmOpen, setConfirmOpen, clearError, setClearError, mutation } = useClearContentCache(
    aggregate.id,
  );
  React.useEffect(() => {
    if (wasConfirmOpen.current && !confirmOpen) triggerRef.current?.focus();
    wasConfirmOpen.current = confirmOpen;
  }, [confirmOpen]);
  const entries = cacheEntriesOf(query.data?.data);
  const unavailable = query.isPending || query.isError || entries.length === 0;
  const openConfirm = () => {
    if (unavailable) return;
    setClearError('');
    setConfirmOpen(true);
  };
  return (
    <section aria-labelledby={SECTION_TITLE_ID} className="border-t border-border-soft pt-4">
      <CacheSectionHeader
        unavailable={unavailable}
        onClear={openConfirm}
        onRefresh={() => void query.refetch()}
        refreshing={query.isFetching}
        triggerRef={triggerRef}
      />
      <div className="mt-2">
        <CacheSectionBody query={query} entries={entries} formats={formats} now={Date.now()} />
      </div>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={(open) => {
          setConfirmOpen(open);
          if (!open) setClearError('');
        }}
        title="清除内容快照？"
        description="清除该聚合全部格式的内容快照。源故障时无法回退，直到下一次成功生成。"
        confirmLabel="确认清除"
        cancelLabel="取消"
        tone="danger"
        loading={mutation.isPending}
        error={clearError || null}
        onConfirm={() => mutation.mutate()}
      />
    </section>
  );
}
