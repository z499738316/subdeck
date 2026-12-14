import * as React from 'react';
import {
  flexRender,
  type Column,
  type HeaderGroup,
  type Row,
  type RowData,
} from '@tanstack/react-table';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from './empty-state';
import { ErrorState } from './error-state';
import type { dataTableFeatures, DataTableColumnMeta } from './data-table-features';
import { cn } from '@/lib/utils';

type Features = typeof dataTableFeatures;

const alignClass = {
  left: 'text-left',
  right: 'text-right',
  center: 'text-center',
} as const;

export function TableHead<T extends RowData>({
  headerGroups,
  showAction,
}: {
  headerGroups: HeaderGroup<Features, T>[];
  showAction: boolean;
}) {
  return (
    <thead>
      {headerGroups.map((group) => (
        <tr key={group.id} className="border-b border-border-soft bg-surface-sunken">
          {group.headers.map((header) => {
            const meta = header.column.columnDef.meta;
            return (
              <th
                key={header.id}
                scope="col"
                className={cn(
                  'h-12 px-4 text-left font-mono text-meta font-semibold uppercase tracking-label text-muted',
                  meta?.align && alignClass[meta.align],
                  meta?.className,
                )}
              >
                {header.isPlaceholder
                  ? null
                  : flexRender(header.column.columnDef.header, header.getContext())}
              </th>
            );
          })}
          {showAction ? (
            <th
              scope="col"
              className="h-12 px-4 text-right font-mono text-meta font-semibold uppercase tracking-label text-muted"
            >
              操作
            </th>
          ) : null}
        </tr>
      ))}
    </thead>
  );
}

function SkeletonRows<T extends RowData>({
  columns,
  columnCount,
  dense,
}: {
  columns: Column<Features, T>[];
  columnCount: number;
  dense?: boolean;
}) {
  return (
    <>
      {Array.from({ length: 5 }).map((_, rowIndex) => (
        <tr key={`skeleton-${rowIndex}`} className="border-b border-border-soft last:border-b-0">
          {columns.map((column) => {
            const meta = column.columnDef.meta;
            return (
              <td
                key={column.id}
                className={cn(
                  'h-12 px-4 py-1.5',
                  dense && 'h-11 py-1',
                  meta?.align && alignClass[meta.align],
                  meta?.className,
                )}
              >
                <SkeletonCell meta={meta} />
              </td>
            );
          })}
          {columns.length < columnCount ? (
            <td className={cn('h-12 px-4 py-1.5', dense && 'h-11 py-1')}>
              <SkeletonCell meta={{ skeleton: 'actions' }} />
            </td>
          ) : null}
        </tr>
      ))}
    </>
  );
}

function renderBodyRows<T extends RowData>({
  rows,
  dense,
  onRowOpen,
  rowLabel,
}: {
  rows: Row<Features, T>[];
  dense?: boolean;
  onRowOpen?: (row: T) => void;
  rowLabel?: (row: T) => string;
}) {
  return rows.map((row) => (
    <tr key={row.id} className="border-b border-border-soft last:border-b-0 hover:bg-surface-hover">
      {row.getAllCells().map((cell) => {
        const meta = cell.column.columnDef.meta;
        return (
          <td
            key={cell.id}
            className={cn(
              'h-12 px-4 py-3 align-middle text-body text-text-soft',
              dense && 'h-11 py-2.5 text-sm',
              meta?.align && alignClass[meta.align],
              meta?.className,
            )}
          >
            {flexRender(cell.column.columnDef.cell, cell.getContext())}
          </td>
        );
      })}
      {onRowOpen ? (
        <td className={cn('h-12 px-4 py-3 text-right', dense && 'h-11 py-2.5')}>
          <RowAction row={row.original} rowLabel={rowLabel} onRowOpen={onRowOpen} />
        </td>
      ) : null}
    </tr>
  ));
}

export function TableBody<T extends RowData>({
  rows,
  columns,
  columnCount,
  isLoading,
  error,
  onRetry,
  empty,
  onRowOpen,
  rowLabel,
  dense,
}: {
  rows: Row<Features, T>[];
  columns: Column<Features, T>[];
  columnCount: number;
  isLoading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  empty?: React.ReactNode;
  onRowOpen?: (row: T) => void;
  rowLabel?: (row: T) => string;
  dense?: boolean;
}) {
  return (
    <tbody aria-busy={isLoading || undefined}>
      {isLoading ? (
        <SkeletonRows columns={columns} columnCount={columnCount} dense={dense} />
      ) : error ? (
        <tr>
          <td colSpan={columnCount} className="p-4">
            <ErrorState compact error={error} onRetry={onRetry} />
          </td>
        </tr>
      ) : rows.length === 0 ? (
        <tr>
          <td colSpan={columnCount} className="p-4">
            {empty || <EmptyState compact title="暂无数据" />}
          </td>
        </tr>
      ) : (
        renderBodyRows({ rows, dense, onRowOpen, rowLabel })
      )}
    </tbody>
  );
}

function RowAction<T>({
  row,
  rowLabel,
  onRowOpen,
}: {
  row: T;
  rowLabel?: (row: T) => string;
  onRowOpen: (row: T) => void;
}) {
  return (
    <Button
      variant="ghost"
      size="md"
      onClick={() => onRowOpen(row)}
      aria-label={`查看${rowLabel ? rowLabel(row) : ''}`}
    >
      查看
    </Button>
  );
}

export function MobileCards<T extends RowData>({
  rows,
  columns,
  isLoading,
  error,
  onRetry,
  empty,
  onRowOpen,
  rowLabel,
}: {
  rows: Row<Features, T>[];
  columns: Column<Features, T>[];
  isLoading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  empty?: React.ReactNode;
  onRowOpen?: (row: T) => void;
  rowLabel?: (row: T) => string;
}) {
  if (isLoading) return <MobileSkeletons columns={columns} />;
  if (error) {
    return (
      <div className="p-4">
        <ErrorState compact error={error} onRetry={onRetry} />
      </div>
    );
  }
  if (rows.length === 0) {
    return <div className="p-4">{empty || <EmptyState compact title="暂无数据" />}</div>;
  }
  return <>{rows.map((row) => renderMobileCard(row, onRowOpen, rowLabel))}</>;
}

function SkeletonBar({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn('sd-skeleton h-3 rounded-xs bg-surface-active', className)} />
  );
}

function SkeletonCell({ meta }: { meta?: DataTableColumnMeta }) {
  if (meta?.skeleton === 'two-line') {
    return (
      <span aria-hidden className="flex h-[35px] flex-col justify-center gap-1">
        <SkeletonBar className="w-3/4" />
        <SkeletonBar className="h-2.5 w-1/2" />
      </span>
    );
  }
  if (meta?.skeleton === 'actions') {
    return (
      <span aria-hidden className="flex h-9 items-center justify-end gap-1">
        <SkeletonBar className="w-12" />
        <SkeletonBar className="w-8" />
      </span>
    );
  }
  return (
    <span aria-hidden className="flex h-5 items-center">
      <SkeletonBar className={meta?.skeletonWidth ?? 'w-full'} />
    </span>
  );
}

function MobileSkeletons<T extends RowData>({ columns }: { columns: Column<Features, T>[] }) {
  const visible = columns.filter((column) => !column.columnDef.meta?.hideOnMobile);
  return (
    <div aria-hidden="true">
      {Array.from({ length: 3 }).map((_, index) => (
        <div key={index} className="p-4" data-testid="mobile-skeleton-card">
          <dl className="grid grid-cols-[96px_1fr] gap-x-2 gap-y-1.5">
            {visible.map((column) => {
              const meta = column.columnDef.meta;
              return (
                <React.Fragment key={column.id}>
                  <dt className="text-meta text-dim">{meta?.mobileLabel || column.id}</dt>
                  <dd className="min-w-0 break-words text-body text-text-soft">
                    {meta?.skeleton === 'actions' ? (
                      <span aria-hidden className="flex h-10 items-center justify-end gap-1">
                        <SkeletonBar className="w-12" />
                        <SkeletonBar className="w-8" />
                      </span>
                    ) : (
                      <SkeletonCell meta={meta} />
                    )}
                  </dd>
                </React.Fragment>
              );
            })}
          </dl>
        </div>
      ))}
    </div>
  );
}

function renderMobileCard<T extends RowData>(
  row: Row<Features, T>,
  onRowOpen?: (row: T) => void,
  rowLabel?: (row: T) => string,
) {
  return (
    <div key={row.id} className="p-4" data-testid="mobile-card">
      <dl className="grid grid-cols-[96px_1fr] gap-x-2 gap-y-1.5">
        {row
          .getAllCells()
          .filter((cell) => !cell.column.columnDef.meta?.hideOnMobile)
          .map((cell) => {
            const meta = cell.column.columnDef.meta;
            return (
              <React.Fragment key={cell.id}>
                <dt className="text-meta text-dim">{meta?.mobileLabel || cell.column.id}</dt>
                <dd className="min-w-0 break-words text-body text-text-soft">
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </dd>
              </React.Fragment>
            );
          })}
      </dl>
      {onRowOpen ? (
        <div className="mt-3 flex justify-end">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onRowOpen(row.original)}
            aria-label={`查看${rowLabel ? rowLabel(row.original) : ''}`}
          >
            查看
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function TablePagination({
  count,
  page,
  pageCount,
  onPageChange,
}: {
  count: number;
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
}) {
  return (
    <div className="flex min-h-14 flex-wrap items-center justify-between gap-2">
      <span className="text-meta text-muted">
        共 {count} 条{pageCount > 1 ? ` · 第 ${page}/${pageCount} 页` : ''}
      </span>
      {pageCount > 1 ? (
        <div className="flex items-center gap-1">
          <Button
            variant="secondary"
            size="md"
            onClick={() => onPageChange(page - 1)}
            disabled={page <= 1}
            aria-label="上一页"
          >
            <ChevronLeft aria-hidden className="size-4" />
          </Button>
          <span className="min-w-16 text-center font-mono text-meta text-muted num">
            {page} / {pageCount}
          </span>
          <Button
            variant="secondary"
            size="md"
            onClick={() => onPageChange(page + 1)}
            disabled={page >= pageCount}
            aria-label="下一页"
          >
            <ChevronRight aria-hidden className="size-4" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
