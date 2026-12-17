/*
 * AI 集群表格视图（≥900）：一行 = 一个上游连接。行不整体可点击，
 * 键盘入口是集群名链接与「管理模型」；操作菜单含可用性/接入/创建副本/删除。
 */
import type { ColumnDef } from '@tanstack/react-table';
import { Link } from 'react-router-dom';
import {
  BarChart3,
  Cpu,
  LayoutGrid,
  MoreHorizontal,
  Plus,
  Table2,
  Trash2,
  Wrench,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconPod } from '@/components/common/icon-pod';
import { StatusChip } from '@/components/common/status-chip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { CardIconAction } from '@/components/common/card-frame';
import { DataTable } from '@/components/common/data-table';
import type { dataTableFeatures } from '@/components/common/data-table-features';
import type { ResourceSummary } from '@/lib/contracts/generated';
import { clusterBaseHost, clusterModelStats } from '@/lib/ai-cluster';
import { ttsNeedsProviderReconfig } from '../ai-model/tts-reconfig';
import type { ResourceCardHandlers } from '../list/resource-card';
import type { ResourceView } from '../list/constants';
import { updatedText } from '../list/resource-stats';
import { ClusterKeyBadge } from './ai-cluster-card';

type ClusterColumn = ColumnDef<typeof dataTableFeatures, ResourceSummary>;

/** 卡片/表格视图切换：≥900 才显示（<900 只提供卡片）；纯图标 + aria-label/title。 */
export function ClusterViewToggle({
  view,
  onChange,
}: {
  view: ResourceView;
  onChange: (view: ResourceView) => void;
}) {
  return (
    <div
      className="hidden items-center gap-0.5 rounded-sm border border-border bg-surface p-0.5 lg:inline-flex"
      role="group"
      aria-label="视图切换"
    >
      <Button
        size="icon-sm"
        variant={view === 'grid' ? 'secondary' : 'ghost'}
        aria-label="卡片视图"
        title="卡片视图"
        aria-pressed={view === 'grid'}
        onClick={() => onChange('grid')}
        data-testid="view-grid"
      >
        <LayoutGrid aria-hidden className="size-3.5" />
      </Button>
      <Button
        size="icon-sm"
        variant={view === 'table' ? 'secondary' : 'ghost'}
        aria-label="表格视图"
        title="表格视图"
        aria-pressed={view === 'table'}
        onClick={() => onChange('table')}
        data-testid="view-table"
      >
        <Table2 aria-hidden className="size-3.5" />
      </Button>
    </div>
  );
}

function clusterNameColumn(): ClusterColumn {
  return {
    header: '名称',
    meta: { mobileLabel: '名称', className: 'w-[24%]', skeleton: 'two-line' },
    cell: ({ row }) => {
      const host = clusterBaseHost(row.original.ai);
      return (
        <div className="flex min-w-0 items-center gap-2.5 py-1">
          <IconPod kind="ai" size={28} icon={Cpu} />
          <div className="flex min-w-0 flex-col justify-center">
            <Link
              to={`/r/${row.original.id}`}
              className="block truncate text-body font-medium text-text hover:text-accent"
              title={row.original.name}
              data-testid={`cluster-link-${row.original.id}`}
            >
              {row.original.name}
            </Link>
            <span className="truncate font-mono text-meta text-muted" title={host}>
              {host}
            </span>
          </div>
        </div>
      );
    },
  };
}

function modelsColumn(): ClusterColumn {
  return {
    header: '模型',
    meta: { mobileLabel: '模型', className: 'w-[21%]', skeleton: 'two-line' },
    cell: ({ row }) => {
      const stats = clusterModelStats(row.original.ai);
      return (
        <div className="flex h-[35px] min-w-0 flex-col justify-center gap-0.5">
          <span className="font-mono text-meta text-text-soft">{stats.modelCount} 个</span>
          <span
            className="truncate text-meta text-muted"
            title={`${stats.mappingCount} 个对外名 · ${stats.endpointCount} 条端点`}
          >
            {stats.mappingCount} 个对外名
          </span>
        </div>
      );
    },
  };
}

function keyColumn(): ClusterColumn {
  return {
    header: '密钥',
    meta: { mobileLabel: '密钥', className: 'w-[12%]', skeleton: 'line', skeletonWidth: 'w-16' },
    cell: ({ row }) => (
      <span className="flex h-5 items-center">
        <ClusterKeyBadge ai={row.original.ai} />
      </span>
    ),
  };
}

function statusColumn(): ClusterColumn {
  return {
    header: '状态',
    meta: { mobileLabel: '状态', className: 'w-[22%]', skeleton: 'line', skeletonWidth: 'w-20' },
    cell: ({ row }) => {
      const stats = clusterModelStats(row.original.ai);
      const needsReconfig = ttsNeedsProviderReconfig(row.original.ai).needsReconfig;
      if (needsReconfig) {
        return (
          <div className="flex h-5 min-w-0 items-center">
            <StatusChip tone="warn" className="shrink-0" title="打开模型编辑器配置 TTS 上游供应商">
              {row.original.enabled ? '启用' : '停用'} · 需重新配置 provider
            </StatusChip>
          </div>
        );
      }
      return (
        <div className="flex h-5 min-w-0 items-center gap-1.5">
          <StatusChip tone={row.original.enabled ? 'success' : 'neutral'}>
            {row.original.enabled ? '启用' : '停用'}
          </StatusChip>
          {stats.allDisabled ? (
            <span className="truncate text-meta text-warn">全部模型停用</span>
          ) : null}
        </div>
      );
    },
  };
}

function updatedColumn(): ClusterColumn {
  return {
    header: '更新',
    meta: {
      mobileLabel: '更新',
      align: 'right',
      className: 'w-[10%]',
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

function ClusterRowMenu({
  resource,
  handlers,
}: {
  resource: ResourceSummary;
  handlers: ResourceCardHandlers;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={`更多操作：${resource.name}`}
          title="更多"
          data-testid={`action-more-cluster-${resource.id}`}
        >
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => handlers.onAvailability(resource)}>
          <BarChart3 aria-hidden className="size-3.5" />
          可用性
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => handlers.onDuplicate(resource)}>
          <Plus aria-hidden className="size-3.5" />
          创建副本
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem destructive onSelect={() => handlers.onDelete(resource)}>
          <Trash2 aria-hidden className="size-3.5" />
          删除
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function actionsColumn(handlers: ResourceCardHandlers): ClusterColumn {
  return {
    header: '操作',
    meta: { mobileLabel: '操作', align: 'right', className: 'w-[11%]', skeleton: 'actions' },
    cell: ({ row }) => (
      <div className="flex items-center justify-end gap-1">
        <CardIconAction
          label={`管理模型 ${row.original.name}`}
          icon={Wrench}
          to={`/r/${row.original.id}`}
          variant="secondary"
          testId={`action-manage-cluster-${row.original.id}`}
        />
        <ClusterRowMenu resource={row.original} handlers={handlers} />
      </div>
    ),
  };
}

function clusterColumns(handlers: ResourceCardHandlers): ClusterColumn[] {
  return [
    clusterNameColumn(),
    modelsColumn(),
    keyColumn(),
    statusColumn(),
    updatedColumn(),
    actionsColumn(handlers),
  ];
}

export function AiClustersTable({
  clusters,
  handlers,
}: {
  clusters: ResourceSummary[];
  handlers: ResourceCardHandlers;
}) {
  return (
    <DataTable
      columns={clusterColumns(handlers)}
      data={clusters}
      getRowId={(row) => String(row.id)}
      mobileCards={false}
      empty={<span className="text-meta text-muted">没有可展示的 AI 模型。</span>}
      ariaLabel="AI 模型列表"
      caption="AI 模型列表，包含模型数、对外名、密钥、启用状态、更新与操作"
      tableClassName="min-w-[760px]"
      testId="ai-clusters-table"
    />
  );
}
