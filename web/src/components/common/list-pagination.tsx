import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';

export interface ListPaginationProps {
  /** 服务端返回的完整匹配总数。 */
  total: number;
  page: number;
  pageSize: number;
  /** 服务端 totalPages；缺省按 total/pageSize 计算（空集合仍为 1）。 */
  pageCount?: number;
  /** 计数单位：条 / 个 / 台。 */
  unit?: string;
  onPageChange: (page: number) => void;
  testId?: string;
  className?: string;
}

function PaginationButtons({
  testId,
  prevDisabled,
  nextDisabled,
  onPrev,
  onNext,
}: {
  testId: string;
  prevDisabled: boolean;
  nextDisabled: boolean;
  onPrev: () => void;
  onNext: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Button
        variant="secondary"
        size="sm"
        disabled={prevDisabled}
        aria-label="上一页"
        data-testid={`${testId}-prev`}
        onClick={onPrev}
        className="min-h-10"
      >
        <ChevronLeft aria-hidden className="size-4" />
        上一页
      </Button>
      <Button
        variant="secondary"
        size="sm"
        disabled={nextDisabled}
        aria-label="下一页"
        data-testid={`${testId}-next`}
        onClick={onNext}
        className="min-h-10"
      >
        下一页
        <ChevronRight aria-hidden className="size-4" />
      </Button>
    </div>
  );
}

/** 统一翻页控件（02-ui §2.1）：总数 + 页次 + 每页条数；单页只显示计数行。 */
export function ListPagination({
  total,
  page,
  pageSize,
  pageCount,
  unit = '条',
  onPageChange,
  testId = 'list-pagination',
  className,
}: ListPaginationProps) {
  if (!Number.isFinite(total) || total <= 0) return null;
  const pages = Math.max(1, pageCount ?? Math.ceil(total / Math.max(1, pageSize)));
  const current = Math.min(Math.max(1, page), pages);
  const countText = `共 ${formatNumber(total)} ${unit}`;
  const pageText = pages > 1 ? ` · 第 ${current}/${pages} 页` : '';
  const sizeText = ` · 每页 ${formatNumber(pageSize)} ${unit}`;
  return (
    <nav
      aria-label="分页"
      data-testid={testId}
      className={cn(
        'flex flex-col gap-2 text-meta text-muted sm:flex-row sm:items-center sm:justify-between',
        className,
      )}
    >
      <span className="min-w-0 break-words tabular-nums" aria-live="polite">
        {countText}
        {pageText}
        {sizeText}
      </span>
      {pages > 1 ? (
        <PaginationButtons
          testId={testId}
          prevDisabled={current <= 1}
          nextDisabled={current >= pages}
          onPrev={() => onPageChange(current - 1)}
          onNext={() => onPageChange(current + 1)}
        />
      ) : null}
    </nav>
  );
}
