/**
 * 历史对话抽屉（批次 4 / Phase 4 批 5）：吸顶搜索、游标分页追加、删除二次确认；
 * 关键词 trim 后为空 = 不过滤；关闭重开保留关键词、清空已加载更早页。
 */
import * as React from 'react';
import { SideDrawer } from '@/components/common/side-drawer';
import { SearchInput } from '@/components/common/search-input';
import { InlineError } from '@/components/common/inline-error';
import { Button } from '@/components/ui/button';
import {
  historyErrorMessage,
  useConversationHistory,
  useInvalidateConversationHistory,
  type HistoryPage,
} from './use-conversation';
import { HistoryGroupedList, HistoryLoadMoreButton } from './history-item';
import type { HistoryRow } from './history-item';
import { HistoryDeleteDialog } from './history-delete-dialog';

function groupLabel(timestamp: number): string {
  const day = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  if (timestamp >= startOfToday) return '今天';
  if (timestamp >= startOfToday - day) return '昨天';
  if (timestamp >= now - 7 * day) return '最近 7 天';
  return '更早';
}

/** 按时间标签分组（保持首次出现的组顺序）。 */
function groupRowsByLabel(rows: HistoryRow[]): Map<string, HistoryRow[]> {
  const groups = new Map<string, HistoryRow[]>();
  for (const row of rows) {
    const label = groupLabel(row.lastMessageAt);
    const bucket = groups.get(label) ?? [];
    bucket.push(row);
    groups.set(label, bucket);
  }
  return groups;
}

/** 累积各页条目（过滤无消息会话、按 id 去重）。 */
function collectHistoryRows(pages: HistoryPage[] | undefined): HistoryRow[] {
  const seen = new Set<number>();
  const rows: HistoryRow[] = [];
  for (const page of pages ?? []) {
    for (const row of page.data) {
      if (row.lastMessageAt > 0 && !seen.has(row.id)) {
        seen.add(row.id);
        rows.push(row as HistoryRow);
      }
    }
  }
  return rows;
}

function HistorySkeleton({ searching }: { searching: boolean }): React.ReactElement {
  return (
    <div
      role="status"
      aria-busy="true"
      className="space-y-2"
      data-testid={searching ? 'history-search-status' : undefined}
    >
      {searching ? <p className="text-meta text-muted">搜索中…</p> : null}
      <div className="sd-skeleton h-10 w-full" />
      <div className="sd-skeleton h-10 w-full" />
      <div className="sd-skeleton h-10 w-full" />
    </div>
  );
}

function HistorySearchEmpty({ onClear }: { onClear(): void }): React.ReactElement {
  return (
    <div className="flex flex-col items-center gap-2 py-8" data-testid="history-search-empty">
      <p className="text-muted">没有找到相关对话</p>
      <Button variant="secondary" size="sm" onClick={onClear} data-testid="history-search-clear">
        清除搜索
      </Button>
    </div>
  );
}

function HistoryListContent({
  query,
  q,
  rows,
  currentId,
  onSelect,
  onDeleteClick,
  onClear,
}: {
  query: ReturnType<typeof useConversationHistory>;
  q: string;
  rows: HistoryRow[];
  currentId: number | null;
  onSelect(id: number): void;
  onDeleteClick(row: HistoryRow): void;
  onClear(): void;
}): React.ReactElement {
  if (query.isError) {
    return (
      <InlineError
        message={historyErrorMessage(query.error)}
        onRetry={() => void query.refetch()}
        testId="history-error"
      />
    );
  }
  if (query.isLoading) return <HistorySkeleton searching={q !== ''} />;
  if (rows.length === 0) {
    if (q !== '') return <HistorySearchEmpty onClear={onClear} />;
    return (
      <p className="py-8 text-center text-muted" data-testid="history-empty">
        还没有对话
      </p>
    );
  }
  return (
    <HistoryGroupedList
      groups={groupRowsByLabel(rows)}
      currentId={currentId}
      onSelect={onSelect}
      onDeleteClick={onDeleteClick}
    />
  );
}

export interface HistoryDrawerProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  currentId: number | null;
  onSelect(id: number): void;
  onDelete(id: number, title: string): void | Promise<void>;
}

/** 删除回调包装：删除成功后失效历史查询（搜索态与全量态同步）。 */
function useHistoryDelete(
  onDelete: HistoryDrawerProps['onDelete'],
): (id: number, title: string) => void {
  const invalidateHistory = useInvalidateConversationHistory();
  return React.useCallback(
    (id: number, title: string): void => {
      const result = onDelete(id, title);
      if (result !== undefined && typeof result.then === 'function') {
        void result.then(
          () => invalidateHistory(),
          () => undefined,
        );
      } else {
        void invalidateHistory();
      }
    },
    [invalidateHistory, onDelete],
  );
}

function HistorySearchBar({
  keyword,
  onChange,
  onClear,
}: {
  keyword: string;
  onChange(value: string): void;
  onClear(): void;
}): React.ReactElement {
  return (
    <div
      className="sticky top-0 z-[var(--z-sticky)] -mx-6 -mt-4 border-b border-border-soft bg-surface-raised px-6 pb-3 pt-4"
      data-testid="history-search"
    >
      <SearchInput
        id="history-search-input"
        label="搜索对话"
        placeholder="搜索标题或消息"
        debounceMs={300}
        value={keyword}
        onChange={onChange}
        onClear={onClear}
      />
    </div>
  );
}

export function HistoryDrawer({
  open,
  onOpenChange,
  returnFocusRef,
  currentId,
  onSelect,
  onDelete,
}: HistoryDrawerProps): React.ReactElement {
  const [keyword, setKeyword] = React.useState('');
  const [deleteTarget, setDeleteTarget] = React.useState<HistoryRow | null>(null);
  const handleDelete = useHistoryDelete(onDelete);
  const q = keyword.trim();
  const query = useConversationHistory(q, open);
  const rows = collectHistoryRows(query.data?.pages);
  const clearSearch = React.useCallback(() => setKeyword(''), []);
  return (
    <>
      <SideDrawer
        open={open}
        onOpenChange={onOpenChange}
        title="历史对话"
        returnFocusRef={returnFocusRef}
        width="narrow"
      >
        <HistorySearchBar keyword={keyword} onChange={setKeyword} onClear={clearSearch} />
        <div className="mt-3 space-y-3">
          <HistoryListContent
            query={query}
            q={q}
            rows={rows}
            currentId={currentId}
            onSelect={onSelect}
            onDeleteClick={setDeleteTarget}
            onClear={clearSearch}
          />
          {rows.length > 0 && query.hasNextPage ? (
            <HistoryLoadMoreButton
              loading={query.isFetchingNextPage}
              onLoadMore={() => void query.fetchNextPage()}
            />
          ) : null}
        </div>
      </SideDrawer>
      <HistoryDeleteDialog
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDelete={handleDelete}
      />
    </>
  );
}
