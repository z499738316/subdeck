import type * as React from 'react';
import {
  useTable,
  type Column,
  type ColumnDef,
  type Row,
  type RowData,
} from '@tanstack/react-table';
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
  tableClassName?: string;
  testId?: string;
}

function PaginationRow({
  count,
  page,
  pageCount,
  onPageChange,
}: {
  count: number;
  page?: number;
  pageCount?: number;
  onPageChange?: (page: number) => void;
}) {
  if (page === undefined || pageCount === undefined || pageCount <= 0 || !onPageChange) return null;
  return (
    <TablePagination count={count} page={page} pageCount={pageCount} onPageChange={onPageChange} />
  );
}

function MobileCardList<T extends RowData>({
  rows,
  columns,
  isLoading,
  error,
  onRetry,
  empty,
  mobileCards,
  onRowOpen,
  rowLabel,
}: {
  rows: Row<typeof dataTableFeatures, T>[];
  columns: Column<typeof dataTableFeatures, T>[];
  isLoading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  empty?: React.ReactNode;
  mobileCards: boolean;
  onRowOpen?: (row: T) => void;
  rowLabel?: (row: T) => string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col divide-y divide-border-soft lg:hidden',
        !mobileCards && 'hidden',
      )}
    >
      <MobileCards
        rows={rows}
        columns={columns}
        isLoading={isLoading}
        error={error}
        onRetry={onRetry}
        empty={empty}
        onRowOpen={onRowOpen}
        rowLabel={rowLabel}
      />
    </div>
  );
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
  tableClassName,
  testId,
}: DataTableProps<T>) {
  const table = useTable({ features: dataTableFeatures, columns, data, getRowId });
  const rows = table.getRowModel().rows;
  const leafColumns = table.getAllLeafColumns();
  const columnCount = columns.length + (onRowOpen ? 1 : 0);

  return (
    <div className={cn('flex flex-col gap-2', className)} data-testid={testId}>
      <div
        role="region"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- 可横向滚动的数据表区域：键盘用户必须能聚焦后用方向键滚动（WCAG 2.1.1）；role=region 无点击语义，不构成控件。
        tabIndex={0}
        aria-label={`${ariaLabel}，可横向滚动`}
        className="sd-scroll-x rounded-lg border border-border-soft bg-surface"
      >
        <table
          className={cn(
            'w-full border-collapse text-body max-lg:hidden',
            tableClassName ?? 'min-w-[640px]',
          )}
        >
          {caption ? <caption className="sr-only">{caption}</caption> : null}
          <TableHead headerGroups={table.getHeaderGroups()} showAction={Boolean(onRowOpen)} />
          <TableBody
            rows={rows}
            columns={leafColumns}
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
        <MobileCardList
          rows={rows}
          columns={leafColumns}
          isLoading={isLoading}
          error={error}
          onRetry={onRetry}
          empty={empty}
          mobileCards={mobileCards}
          onRowOpen={onRowOpen}
          rowLabel={rowLabel}
        />
      </div>
      <PaginationRow
        count={data.length}
        page={page}
        pageCount={pageCount}
        onPageChange={onPageChange}
      />
    </div>
  );
}
