import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ColumnDef } from '@tanstack/react-table';
import { DataTable } from './data-table';
import type { dataTableFeatures } from './data-table-features';

interface Item {
  name: string;
  status: string;
}

const columns: ColumnDef<typeof dataTableFeatures, Item>[] = [
  {
    id: 'name',
    header: '名称',
    meta: { mobileLabel: '名称', skeleton: 'two-line', className: 'w-[70%]' },
    cell: ({ row }) => row.original.name,
  },
  {
    id: 'status',
    header: '状态',
    meta: {
      mobileLabel: '状态',
      skeleton: 'line',
      skeletonWidth: 'w-16',
      align: 'right',
      className: 'w-[30%]',
    },
    cell: ({ row }) => row.original.status,
  },
];

describe('DataTable 骨架', () => {
  it('按 leaf columns 渲染骨架单元格，图形 aria-hidden', () => {
    const { container } = render(
      <DataTable
        columns={columns}
        data={[]}
        isLoading
        ariaLabel="资源列表"
        tableClassName="table-fixed min-w-[70rem]"
        testId="resource-table"
      />,
    );
    const table = container.querySelector('table')!;
    expect(table.className).toContain('table-fixed');
    expect(table.className).toContain('min-w-[70rem]');
    expect(table.querySelectorAll('thead th')).toHaveLength(2);
    expect(table.querySelectorAll('tbody tr')).toHaveLength(5);
    expect(table.querySelectorAll('tbody td')).toHaveLength(10);
    expect(table.querySelectorAll('tbody td > [aria-hidden="true"]')).toHaveLength(10);
    expect(table.querySelector('tbody')?.getAttribute('aria-busy')).toBe('true');
    expect(container.querySelectorAll('[data-testid="mobile-skeleton-card"]')).toHaveLength(3);
    expect(container.querySelectorAll('[data-testid="mobile-skeleton-card"] dl')).toHaveLength(3);
    expect(
      container.querySelector('[data-testid="mobile-skeleton-card"] [aria-hidden="true"]'),
    ).not.toBeNull();
  });

  it('无 isLoading 时不渲染骨架，数据行按原样输出', () => {
    const { container } = render(
      <DataTable columns={columns} data={[{ name: '资源 A', status: '已发布' }]} />,
    );
    expect(container.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(container.textContent).toContain('资源 A');
    expect(container.textContent).toContain('已发布');
    expect(container.querySelectorAll('[data-testid="mobile-skeleton-card"]')).toHaveLength(0);
    expect(container.querySelector('[data-testid="mobile-card"]')).not.toBeNull();
  });
});
