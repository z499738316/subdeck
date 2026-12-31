/**
 * 历史对话条目（批次 4 收尾拆分，02-ui §6.8）：打开按钮与删除按钮并列（按钮不
 * 嵌套）。拆分自 history-drawer.tsx（只挪结构，不改文案与 testid）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Trash2 } from 'lucide-react';

export interface HistoryRow {
  id: number;
  title: string;
  lastMessageAt: number;
}

export interface HistoryItemRowProps {
  row: HistoryRow;
  currentId: number | null;
  onSelect(id: number): void;
  /** 点删除按钮：交由抽屉层弹二次确认。 */
  onDeleteClick(row: HistoryRow): void;
}

export function HistoryItemRow({
  row,
  currentId,
  onSelect,
  onDeleteClick,
}: HistoryItemRowProps): React.ReactElement {
  return (
    <li className="flex items-center gap-1">
      <button
        type="button"
        aria-current={currentId === row.id || undefined}
        onClick={() => onSelect(row.id)}
        className="min-w-0 flex-1 rounded-sm px-2 py-2 text-left hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-focus-ring aria-[current=true]:border-l-2 aria-[current=true]:border-accent aria-[current=true]:bg-surface-hover"
        data-testid="history-item"
      >
        <span className="sr-only">打开对话 </span>
        <span className="block truncate text-sm text-text">
          {row.title === '' ? `对话 #${row.id}` : row.title}
        </span>
        <time className="text-meta text-dim">
          {new Date(row.lastMessageAt).toLocaleString('zh-CN', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })}
        </time>
      </button>
      <button
        type="button"
        aria-label={`删除对话 ${row.title === '' ? `#${row.id}` : row.title}`}
        onClick={() => onDeleteClick(row)}
        className="inline-flex size-10 shrink-0 items-center justify-center rounded-sm text-muted hover:bg-surface-hover hover:text-danger focus-visible:outline-2 focus-visible:outline-focus-ring"
        data-testid="history-delete"
      >
        <Trash2 aria-hidden className="size-4" />
      </button>
    </li>
  );
}

/** 分组列表：按组标签分节渲染条目（分组结果由抽屉层传入）。 */
export function HistoryGroupedList({
  groups,
  currentId,
  onSelect,
  onDeleteClick,
}: {
  groups: Map<string, HistoryRow[]>;
  currentId: number | null;
  onSelect(id: number): void;
  onDeleteClick(row: HistoryRow): void;
}): React.ReactElement {
  return (
    <div className="space-y-4" data-testid="history-list">
      {[...groups.entries()].map(([label, bucket]) => (
        <section key={label}>
          <h3 className="mb-1 text-meta font-medium text-muted">{label}</h3>
          <ul className="space-y-1">
            {bucket.map((row) => (
              <HistoryItemRow
                key={row.id}
                row={row}
                currentId={currentId}
                onSelect={onSelect}
                onDeleteClick={onDeleteClick}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** 「加载更早」按钮（有下一页游标时渲染；加载中 loading，文字不变）。 */
export function HistoryLoadMoreButton({
  onLoadMore,
  loading = false,
}: {
  onLoadMore(): void;
  loading?: boolean;
}): React.ReactElement {
  return (
    <Button
      variant="secondary"
      size="sm"
      loading={loading}
      loadingLabel="加载更早"
      onClick={onLoadMore}
      data-testid="history-load-more"
    >
      加载更早
    </Button>
  );
}
