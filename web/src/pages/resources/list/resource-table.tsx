import type { ColumnDef } from '@tanstack/react-table';
import { Link } from 'react-router-dom';
import {
  BarChart3,
  BookOpen,
  Cpu,
  FileCode2,
  FileText,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Rss,
  Trash2,
  Tv,
  type LucideIcon,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CardIconAction } from '@/components/common/card-frame';
import { DataTable } from '@/components/common/data-table';
import type { dataTableFeatures } from '@/components/common/data-table-features';
import { IconPod, type IconPodKind } from '@/components/common/icon-pod';
import { StatusChip } from '@/components/common/status-chip';
import { TypeBadge } from '@/components/common/type-badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { ResourceSummary } from '@/lib/contracts/generated';
import { ttsNeedsProviderReconfig } from '../ai-model/tts-reconfig';
import { useListBackState } from '@/app/use-list-back-state';
import type { ResourceCardHandlers } from './resource-card';
import { formatResourceStats, kindCode, resourceAddress, updatedText } from './resource-stats';

type ResourceColumn = ColumnDef<typeof dataTableFeatures, ResourceSummary>;

function TableRowMenu({
  resource,
  handlers,
}: {
  resource: ResourceSummary;
  handlers: ResourceCardHandlers;
}) {
  const enableLocked =
    resource.kind === 'ai_model' &&
    ttsNeedsProviderReconfig(resource.ai).needsReconfig &&
    !resource.enabled;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon-sm" variant="ghost" aria-label={`更多操作：${resource.name}`}>
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          disabled={enableLocked}
          onSelect={() => {
            if (!enableLocked) handlers.onToggle(resource);
          }}
        >
          {enableLocked
            ? '启用资源（需先配置 provider）'
            : resource.enabled
              ? '停用资源'
              : '启用资源'}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => handlers.onDuplicate(resource)}>
          <Plus aria-hidden className="size-3.5" />
          创建副本
        </DropdownMenuItem>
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
  );
}

function TableRowActions({
  resource,
  handlers,
}: {
  resource: ResourceSummary;
  handlers: ResourceCardHandlers;
}) {
  const listBack = useListBackState();
  return (
    <div className="flex items-center justify-end gap-1">
      {resource.sourceUrl ? (
        <CardIconAction
          label={`同步 ${resource.name}`}
          hint="同步"
          icon={RefreshCw}
          loading={handlers.syncingId === resource.id}
          disabled={handlers.syncingId != null && handlers.syncingId !== resource.id}
          onClick={() => handlers.onSync(resource)}
          testId={`action-sync-resource-${resource.id}`}
        />
      ) : null}
      {resource.kind === 'ai_model' ? (
        <CardIconAction
          label={`查看 ${resource.name} 的可用性`}
          hint="可用性"
          icon={BarChart3}
          onClick={() => handlers.onAvailability(resource)}
        />
      ) : null}
      <CardIconAction
        label={`编辑 ${resource.name}`}
        icon={Pencil}
        to={`/r/${resource.id}`}
        state={listBack}
        variant="secondary"
      />
      <TableRowMenu resource={resource} handlers={handlers} />
    </div>
  );
}

const TABLE_ICONS: Record<string, { icon: LucideIcon; kind: IconPodKind }> = {
  rules: { icon: FileCode2, kind: 'rules' },
  tvbox_json: { icon: Tv, kind: 'tvbox' },
  legado_book_source: { icon: BookOpen, kind: 'book-source' },
  opml: { icon: Rss, kind: 'file' },
  raw: { icon: FileText, kind: 'file' },
  ai_model: { icon: Cpu, kind: 'ai' },
};

function RowNameLink({ resource }: { resource: ResourceSummary }) {
  const listBack = useListBackState();
  const icon = TABLE_ICONS[resource.kind] ?? { icon: FileText, kind: 'generic' as const };
  return (
    <div className="flex min-w-0 items-center gap-2.5 py-1">
      <IconPod kind={icon.kind} size={28} icon={icon.icon} />
      <div className="flex min-w-0 flex-col justify-center">
        <Link
          to={`/r/${resource.id}`}
          state={listBack}
          className="block truncate text-body font-medium text-text hover:text-accent"
        >
          {resource.name}
        </Link>
        <div className="truncate font-mono text-meta text-muted">{resource.slug}</div>
      </div>
    </div>
  );
}

function nameColumn(): ResourceColumn {
  return {
    header: '名称',
    meta: { mobileLabel: '名称', className: 'w-[18%]', skeleton: 'two-line' },
    cell: ({ row }) => <RowNameLink resource={row.original} />,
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

function addressColumn(): ResourceColumn {
  return {
    header: '地址',
    meta: { mobileLabel: '地址', className: 'w-[19%]', skeleton: 'line' },
    cell: ({ row }) => {
      const address = resourceAddress(row.original);
      return (
        <span
          className="block h-5 max-w-[260px] truncate font-mono text-meta leading-5 text-text-soft"
          title={address.title}
        >
          {address.text}
        </span>
      );
    },
  };
}

function statsColumn(): ResourceColumn {
  return {
    header: '统计',
    meta: {
      mobileLabel: '统计',
      hideOnMobile: true,
      className: 'w-[10%]',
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
    meta: { mobileLabel: '状态', className: 'w-[20%]', skeleton: 'line', skeletonWidth: 'w-16' },
    cell: ({ row }) => {
      const needsReconfig =
        row.original.kind === 'ai_model' && ttsNeedsProviderReconfig(row.original.ai).needsReconfig;
      return (
        <div className="flex h-5 flex-nowrap items-center gap-1.5">
          {needsReconfig ? (
            <StatusChip tone="warn" className="shrink-0" title="打开模型编辑器配置 TTS 上游供应商">
              {row.original.enabled ? '启用' : '停用'} · 需重新配置 provider
            </StatusChip>
          ) : (
            <StatusChip tone={row.original.enabled ? 'success' : 'neutral'}>
              {row.original.enabled ? '启用' : '停用'}
            </StatusChip>
          )}
          {row.original.sourceError ? <Badge tone="warn">来源异常</Badge> : null}
        </div>
      );
    },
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
    meta: { mobileLabel: '操作', align: 'right', className: 'w-[16%]', skeleton: 'actions' },
    cell: ({ row }) => <TableRowActions resource={row.original} handlers={handlers} />,
  };
}

function resourceColumns(handlers: ResourceCardHandlers): ResourceColumn[] {
  return [
    nameColumn(),
    typeColumn(),
    addressColumn(),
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
  resources: ResourceSummary[];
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
      caption="资源列表，包含类型、地址、统计、状态与操作"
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
