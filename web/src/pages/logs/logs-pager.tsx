import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatNumber } from '@/lib/format';

export function LogsPager({
  total,
  page,
  pageCount,
  onPageChange,
}: {
  total: number;
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
}) {
  return (
    <div
      className="flex min-h-14 flex-wrap items-center justify-between gap-2"
      data-testid="logs-pager"
    >
      <span className="text-meta text-muted">
        共 {formatNumber(total)} 条{pageCount > 1 ? ` · 第 ${page}/${pageCount} 页` : ''}
      </span>
      {pageCount > 1 ? (
        <div className="flex items-center gap-1">
          <Button
            variant="secondary"
            size="lg"
            onClick={() => onPageChange(page - 1)}
            disabled={page <= 1}
            aria-label="上一页"
          >
            <ChevronLeft aria-hidden className="size-3.5" />
            上一页
          </Button>
          <Button
            variant="secondary"
            size="lg"
            onClick={() => onPageChange(page + 1)}
            disabled={page >= pageCount}
            aria-label="下一页"
          >
            下一页
            <ChevronRight aria-hidden className="size-3.5" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
