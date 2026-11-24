import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { SearchInput } from '@/components/common/search-input';
import { StatusLamp } from '@/components/common/status-lamp';
import { formatDateTime, formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { BookSourceItem } from './types';
import { statusTone } from './types';

export const STATUS_FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'pass', label: '通过' },
  { id: 'suspect', label: '疑似' },
  { id: 'unknown', label: '未知' },
  { id: 'unchecked', label: '未体检' },
];

export function BookSourceFilters({
  status,
  onStatus,
  q,
  onQ,
}: {
  status: string;
  onStatus: (status: string) => void;
  q: string;
  onQ: (q: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex flex-wrap gap-1">
        {STATUS_FILTERS.map((item) => (
          <Button
            key={item.id}
            size="sm"
            variant={status === item.id ? 'primary' : 'secondary'}
            aria-pressed={status === item.id}
            onClick={() => onStatus(item.id)}
          >
            {item.label}
          </Button>
        ))}
      </div>
      <SearchInput
        value={q}
        onChange={onQ}
        placeholder="搜索名称 / host / 合集"
        label="搜索书源"
        debounceMs={300}
        className="max-w-[260px]"
      />
    </div>
  );
}

export function BookSourceList({
  items,
  recheckingHash,
  disabled,
  onOpen,
  onRecheck,
}: {
  items: BookSourceItem[];
  recheckingHash: string | null;
  disabled?: boolean;
  onOpen: (hash: string) => void;
  onRecheck: (hash: string) => void;
}) {
  if (!items.length) {
    return <EmptyState compact title="没有符合条件的书源" description="调整筛选或搜索词后再试。" />;
  }
  return (
    <ul className="flex max-h-[46dvh] flex-col gap-1.5 overflow-y-auto">
      {items.map((item) => (
        <BookSourceRow
          key={item.hash}
          item={item}
          rechecking={recheckingHash === item.hash}
          disabled={disabled}
          onOpen={onOpen}
          onRecheck={onRecheck}
        />
      ))}
    </ul>
  );
}

function bookSourceRowMeta(item: BookSourceItem) {
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-meta">
      <span className={cn('truncate', item.status === 'pass' ? 'text-success' : 'text-warn')}>
        {item.reasonLabel ||
          item.reasonCode ||
          (item.status === 'unchecked' ? '尚未体检' : '无原因码')}
      </span>
      <span className="text-dim">耗时 {formatNumber(item.elapsedMs ?? 0)}ms</span>
      {item.collections?.length ? (
        <span className="truncate text-muted">
          {item.collections.map((collection) => collection.name || `#${collection.id}`).join('、')}
        </span>
      ) : null}
    </div>
  );
}

function BookSourceRow({
  item,
  rechecking,
  disabled,
  onOpen,
  onRecheck,
}: {
  item: BookSourceItem;
  rechecking: boolean;
  disabled?: boolean;
  onOpen: (hash: string) => void;
  onRecheck: (hash: string) => void;
}) {
  const blocked = Boolean(disabled || item.disabled || item.singleLimited);
  return (
    <li className="rounded-sm border border-border-soft bg-surface p-2.5">
      <div className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1">
        <button
          type="button"
          className="min-w-0 flex-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent"
          onClick={() => onOpen(item.hash)}
        >
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate text-body font-medium text-text">{item.name}</span>
            <StatusLamp status={statusTone(item.status)} label={item.statusLabel || item.status} />
            {item.expired ? <span className="text-meta text-warn">旧</span> : null}
          </span>
          <span className="mt-0.5 block truncate text-meta text-muted">
            {item.host || '—'} · {item.probeLevel || '—'} ·{' '}
            {item.checkedAt ? formatDateTime(item.checkedAt) : '未体检'}
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="secondary"
            size="sm"
            loading={rechecking}
            disabled={blocked}
            onClick={() => onRecheck(item.hash)}
            title={item.singleLimited ? '5 分钟内只能复检一次' : undefined}
          >
            <RefreshCw aria-hidden className="size-3.5" />
            复检
          </Button>
          <Button variant="ghost" size="sm" onClick={() => onOpen(item.hash)}>
            详情
          </Button>
        </div>
      </div>
      {bookSourceRowMeta(item)}
    </li>
  );
}

export function BookSourcePager({
  page,
  pageCount,
  total,
  onPage,
}: {
  page: number;
  pageCount: number;
  total: number;
  onPage: (page: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-meta text-muted">
        共 {formatNumber(total)} 条 · 第 {page}/{pageCount} 页
      </span>
      <div className="flex items-center gap-1.5">
        <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          <ChevronLeft aria-hidden className="size-3.5" />
          上一页
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={page >= pageCount}
          onClick={() => onPage(page + 1)}
        >
          下一页
          <ChevronRight aria-hidden className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}
