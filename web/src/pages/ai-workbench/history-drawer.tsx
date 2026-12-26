/**
 * 历史对话抽屉（批次 4，02-ui §6.8）：分组、游标分页、删除二次确认；
 * 按钮不嵌套（主体与删除并列）；空会话不显示（前端过滤 lastMessageAt 为 0）。
 * 条目与确认框拆分在 history-item.tsx / history-delete-dialog.tsx（批次 4 收尾）。
 */
import * as React from 'react';
import { SideDrawer } from '@/components/common/side-drawer';
import { InlineError } from '@/components/common/inline-error';
import { useConversationHistoryPage } from './use-conversation';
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

export interface HistoryDrawerProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  currentId: number | null;
  onSelect(id: number): void;
  onDelete(id: number, title: string): void;
}

export function HistoryDrawer({
  open,
  onOpenChange,
  returnFocusRef,
  currentId,
  onSelect,
  onDelete,
}: HistoryDrawerProps): React.ReactElement {
  const [cursor, setCursor] = React.useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<HistoryRow | null>(null);
  const query = useConversationHistoryPage(cursor);
  const rows = (query.data?.data ?? []).filter((row) => row.lastMessageAt > 0) as HistoryRow[];
  const groups = groupRowsByLabel(rows);
  return (
    <>
      <SideDrawer
        open={open}
        onOpenChange={onOpenChange}
        title="历史对话"
        returnFocusRef={returnFocusRef}
        width="narrow"
      >
        {query.isError ? (
          <InlineError
            message="历史对话读取失败"
            onRetry={() => void query.refetch()}
            testId="history-error"
          />
        ) : rows.length === 0 && !query.isLoading ? (
          <p className="py-8 text-center text-muted" data-testid="history-empty">
            还没有对话
          </p>
        ) : (
          <HistoryGroupedList
            groups={groups}
            currentId={currentId}
            onSelect={onSelect}
            onDeleteClick={setDeleteTarget}
          />
        )}
        {query.data?.nextCursor !== null && query.data?.nextCursor !== undefined ? (
          <HistoryLoadMoreButton onLoadMore={() => setCursor(query.data?.nextCursor ?? null)} />
        ) : null}
        {query.isLoading ? (
          <div role="status" aria-busy="true" className="space-y-2">
            <div className="sd-skeleton h-10 w-full" />
            <div className="sd-skeleton h-10 w-full" />
            <div className="sd-skeleton h-10 w-full" />
          </div>
        ) : null}
      </SideDrawer>
      <HistoryDeleteDialog
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDelete={onDelete}
      />
    </>
  );
}
