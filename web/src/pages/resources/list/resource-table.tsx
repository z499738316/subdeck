import type { ColumnDef } from '@tanstack/react-table';
import { Link } from 'react-router-dom';
import { BarChart3, MoreHorizontal, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable, type dataTableFeatures } from '@/components/common/data-table';
import { StatusLamp } from '@/components/common/status-lamp';
import { TypeBadge } from '@/components/common/type-badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { Resource } from '@/lib/api-types';
import type { ResourceCardHandlers } from './resource-card';
import { aiDisplayPath, formatResourceStats, kindCode, updatedText } from './resource-stats';

type ResourceColumn = ColumnDef<typeof dataTableFeatures, Resource>;

function TableRowActions({
  resource,
  handlers,
}: {
  resource: Resource;
  handlers: ResourceCardHandlers;
}) {
  return (
    <div className="flex items-center justify-end gap-1">
      {resource.kind === 'ai_model' ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => handlers.onAvailability(resource)}
          aria-label={`查看 ${resource.name} 的可用性`}
        >
          <BarChart3 aria-hidden className="size-3.5" />
          可用性
        </Button>
      ) : null}
      <Button size="sm" variant="ghost" asChild>
        <Link to={`/r/${resource.id}`} aria-label={`编辑 ${resource.name}`}>
          <Pencil aria-hidden className="size-3.5" />
          编辑
        </Link>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="icon-sm" variant="ghost" aria-label={`更多操作：${resource.name}`}>
            <MoreHorizontal aria-hidden className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => handlers.onAccess(resource)}>接入</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => handlers.onToggle(resource)}>
            {resource.enabled ? '停用资源' : '启用资源'}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => handlers.onDuplicate(resource)}>
            <Plus aria-hidden className="size-3.5" />
            创建副本
          </DropdownMenuItem>
          {resource.sourceUrl ? (
            <DropdownMenuItem onSelect={() => handlers.onSync(resource)}>
              <RefreshCw aria-hidden className="size-3.5" />
              从来源更新
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="text-danger focus:bg-danger-soft focus:text-danger"
            onSelect={() => handlers.onDelete(resource)}
          >
            <Trash2 aria-hidden className="size-3.5" />
            删除资源
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function nameColumn(): ResourceColumn {
  return {
    header: '名称',
    meta: { mobileLabel: '名称', className: 'w-[14%]', skeleton: 'two-line' },
    cell: ({ row }) => (
      <div className="flex h-[35px] min-w-0 flex-col justify-center">
        <Link
          to={`/r/${row.original.id}`}
          className="block truncate text-label font-semibold text-text hover:text-accent"
        >
          {row.original.name}
        </Link>
        <div className="truncate font-mono text-meta text-muted">{row.original.slug}</div>
      </div>
    ),
  };
}

function typeColumn(): ResourceColumn {
  return {
    header: '类型',
    meta: { mobileLabel: '类型', className: 'w-[10%]', skeleton: 'line', skeletonWidth: 'w-14' },
    cell: ({ row }) => (
      <span className="flex h-5 items-center">
        <TypeBadge code={kindCode(row.original)} label={kindCode(row.original)} />
      </span>
    ),
  };
}

function pathColumn(): ResourceColumn {
  return {
    header: '公开地址',
    meta: { mobileLabel: '公开地址', className: 'w-[22%]', skeleton: 'line' },
    cell: ({ row }) => (
      <span
        className="block h-5 max-w-[260px] truncate font-mono text-meta leading-5 text-text-soft"
        title={aiDisplayPath(row.original) || '—'}
      >
        {aiDisplayPath(row.original) || '—'}
      </span>
    ),
  };
}

function statsColumn(): ResourceColumn {
  return {
    header: '统计',
    meta: {
      mobileLabel: '统计',
      hideOnMobile: true,
      className: 'w-[11%]',
      skeleton: 'line',
      skeletonWidth: 'w-4/5',
    },
    cell: ({ row }) => (
      <span
        className="block h-5 truncate text-meta leading-5"
        title={formatResourceStats(row.original)}
      >
        {formatResourceStats(row.original)}
      </span>
    ),
  };
}

function statusColumn(): ResourceColumn {
  return {
    header: '状态',
    meta: { mobileLabel: '状态', className: 'w-[13%]', skeleton: 'line', skeletonWidth: 'w-16' },
    cell: ({ row }) => (
      <div className="flex h-5 flex-nowrap items-center gap-1.5">
        <StatusLamp
          status={row.original.enabled ? 'ok' : 'idle'}
          label={row.original.enabled ? '已发布' : '已停用'}
        />
        {row.original.sourceError ? <Badge tone="warn">来源异常</Badge> : null}
      </div>
    ),
  };
}

function updatedColumn(): ResourceColumn {
  return {
    header: '更新',
    meta: {
      mobileLabel: '更新',
      align: 'right',
      className: 'w-[11%]',
      skeleton: 'line',
      skeletonWidth: 'w-16',
    },
    cell: ({ row }) => (
      <span className="flex h-5 items-center justify-end whitespace-nowrap text-meta">
        {updatedText(row.original)}
      </span>
    ),
  };
}

function actionsColumn(handlers: ResourceCardHandlers): ResourceColumn {
  return {
    header: '操作',
    meta: { mobileLabel: '操作', align: 'right', className: 'w-[19%]', skeleton: 'actions' },
    cell: ({ row }) => <TableRowActions resource={row.original} handlers={handlers} />,
  };
}

function resourceColumns(handlers: ResourceCardHandlers): ResourceColumn[] {
  return [
    nameColumn(),
    typeColumn(),
    pathColumn(),
    statsColumn(),
    statusColumn(),
    updatedColumn(),
    actionsColumn(handlers),
  ];
}

export function ResourceTable({
  resources,
  handlers,
  loading,
}: {
  resources: Resource[];
  handlers: ResourceCardHandlers;
  loading?: boolean;
}) {
  const table = (
    <DataTable
      columns={resourceColumns(handlers)}
      data={resources}
      isLoading={loading}
      getRowId={(row) => String(row.id)}
      empty={<span className="text-meta text-muted">没有可展示的资源。</span>}
      ariaLabel="资源列表"
      caption="资源列表，包含类型、公开地址、统计、状态与操作"
      tableClassName="table-fixed min-w-[70rem]"
      testId="resource-table"
    />
  );
  if (!loading) return table;
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="正在加载资源"
      data-testid="resources-table-skeleton"
    >
      <div aria-hidden="true">{table}</div>
    </div>
  );
}
