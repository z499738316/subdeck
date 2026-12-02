import type { ColumnDef } from '@tanstack/react-table';
import { Badge } from '@/components/ui/badge';
import { DataTable } from '@/components/common/data-table';
import type { dataTableFeatures } from '@/components/common/data-table-features';
import { StatusLamp } from '@/components/common/status-lamp';
import { formatRelative } from '@/lib/format';
import {
  expireText,
  lampStatusOf,
  trafficText,
  ttfbText,
  type SubscriptionCheckView,
} from './subscription-check-model';

type CheckColumn = ColumnDef<typeof dataTableFeatures, SubscriptionCheckView>;

function nameColumn(): CheckColumn {
  return {
    header: '订阅',
    meta: { mobileLabel: '订阅' },
    cell: ({ row }) => (
      <div className="min-w-0">
        <div className="truncate text-label font-semibold text-text">
          {row.original.displayName}
        </div>
        <div className="truncate font-mono text-meta text-muted">
          {row.original.host || (row.original.source === 'local' ? '本地订阅' : '远程订阅')}
        </div>
      </div>
    ),
  };
}

function statusColumn(): CheckColumn {
  return {
    header: '状态',
    meta: { mobileLabel: '状态' },
    cell: ({ row }) => (
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusLamp
          status={lampStatusOf(row.original)}
          label={row.original.statusLabel || '未知'}
        />
        {row.original.checkState === 'config_changed' ? (
          <Badge tone="warn">配置已变更</Badge>
        ) : null}
      </div>
    ),
  };
}

function trafficColumn(): CheckColumn {
  return {
    header: '流量',
    meta: { mobileLabel: '流量' },
    cell: ({ row }) => (
      <span className="whitespace-nowrap text-meta tabular-nums">{trafficText(row.original)}</span>
    ),
  };
}

function expireColumn(): CheckColumn {
  return {
    header: '到期',
    meta: { mobileLabel: '到期' },
    cell: ({ row }) => (
      <span className="whitespace-nowrap text-meta">{expireText(row.original)}</span>
    ),
  };
}

function successColumn(): CheckColumn {
  return {
    header: '最近成功',
    meta: { mobileLabel: '最近成功' },
    cell: ({ row }) => (
      <span className="whitespace-nowrap text-meta">
        {formatRelative(row.original.lastSuccessAt)}
      </span>
    ),
  };
}

function ttfbColumn(): CheckColumn {
  return {
    header: '响应',
    meta: { mobileLabel: '响应', align: 'right' },
    cell: ({ row }) => (
      <span className="whitespace-nowrap text-meta tabular-nums">
        {ttfbText(row.original)}
        {row.original.ttfb.sampleCount ? (
          <span className="text-dim"> · {row.original.ttfb.sampleCount} 次</span>
        ) : null}
      </span>
    ),
  };
}

function attentionColumn(): CheckColumn {
  return {
    header: '关注',
    meta: { mobileLabel: '关注' },
    cell: ({ row }) =>
      row.original.attention.any ? (
        <span className="text-meta text-warn">{row.original.attention.reasons[0]}</span>
      ) : (
        <span className="text-meta text-dim">—</span>
      ),
  };
}

export function SubscriptionCheckTable({ items }: { items: SubscriptionCheckView[] }) {
  return (
    <DataTable
      columns={[
        nameColumn(),
        statusColumn(),
        trafficColumn(),
        expireColumn(),
        successColumn(),
        ttfbColumn(),
        attentionColumn(),
      ]}
      data={items}
      getRowId={(row) => row.name}
      empty={<span className="text-meta text-muted">没有可展示的订阅。</span>}
      ariaLabel="代理订阅体检"
      caption="代理订阅体检概览，包含状态、流量、到期、响应与关注原因"
      testId="subscription-checks-table"
    />
  );
}
