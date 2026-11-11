import type * as React from 'react';
import { useTable, type ColumnDef, type RowData } from '@tanstack/react-table';
import { cn } from '@/lib/utils';
import { MobileCards, TableBody, TableHead, TablePagination } from './data-table-parts';
import { dataTableFeatures } from './data-table-features';

export type { DataTableColumnMeta } from './data-table-features';
export { dataTableFeatures } from './data-table-features';

export interface DataTableProps<T extends RowData> {
  columns: ColumnDef<typeof dataTableFeatures, T>[];
  data: T[];
  isLoading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  empty?: React.ReactNode;
  mobileCards?: boolean;
  getRowId?: (row: T, index: number) => string;
  page?: number;
  pageCount?: number;
  onPageChange?: (page: number) => void;
  onRowOpen?: (row: T) => void;
  rowLabel?: (row: T) => string;
  dense?: boolean;
  ariaLabel?: string;
  caption?: string;
  className?: string;
  testId?: string;
}

export function DataTable<T extends RowData>({
  columns,
  data,
  isLoading,
  error,
  onRetry,
  empty,
  mobileCards = true,
  getRowId,
  page,
  pageCount,
  onPageChange,
  onRowOpen,
  rowLabel,
  dense,
  ariaLabel = '数据表',
  caption,
  className,
  testId,
}: DataTableProps<T>) {
  const table = useTable({ features: dataTableFeatures, columns, data, getRowId });
  const rows = table.getRowModel().rows;
  const columnCount = columns.length + (onRowOpen ? 1 : 0);

  return (
    <div className={cn('flex flex-col gap-2', className)} data-testid={testId}>
      <div
        role="region"
        tabIndex={0}
        aria-label={`${ariaLabel}，可横向滚动`}
        className="sd-scroll-x rounded-lg border border-border-soft bg-surface"
      >
        <table className="w-full min-w-[640px] border-collapse text-body max-lg:hidden">
          {caption ? <caption className="sr-only">{caption}</caption> : null}
          <TableHead headerGroups={table.getHeaderGroups()} showAction={Boolean(onRowOpen)} />
          <TableBody
            rows={rows}
            columnCount={columnCount}
            isLoading={isLoading}
            error={error}
            onRetry={onRetry}
            empty={empty}
            onRowOpen={onRowOpen}
            rowLabel={rowLabel}
            dense={dense}
          />
        </table>
        <div
          className={cn(
            'flex flex-col divide-y divide-border-soft lg:hidden',
            !mobileCards && 'hidden',
          )}
        >
          <MobileCards
            rows={rows}
            isLoading={isLoading}
            error={error}
            onRetry={onRetry}
            empty={empty}
            onRowOpen={onRowOpen}
            rowLabel={rowLabel}
          />
        </div>
      </div>
      {page !== undefined && pageCount !== undefined && pageCount > 0 && onPageChange ? (
        <TablePagination
          count={data.length}
          page={page}
          pageCount={pageCount}
          onPageChange={onPageChange}
        />
      ) : null}
    </div>
  );
}
