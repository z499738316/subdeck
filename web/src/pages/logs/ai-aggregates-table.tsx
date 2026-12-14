import type { ColumnDef } from '@tanstack/react-table';
import { DataTable } from '@/components/common/data-table';
import type { dataTableFeatures } from '@/components/common/data-table-features';
import { SectionPanel } from '@/components/common/section-panel';
import { cn } from '@/lib/utils';
import { formatCompact, formatCost, formatDateTime, formatNumber } from '@/lib/format';
import type { AiAggregate } from './traffic-model';

/*
 * 费用状态标签只属于聚合行（known/partial/unknown/none），与渠道行
 * （configured/partial/error/unconfigured）枚举不同，不复用渠道映射。
 */
const AGGREGATE_COST_STATUS_LABELS: Record<string, string> = {
  known: '金额完整',
  partial: '部分估算',
  unknown: '费用未知',
  none: '未计费',
};

const AGGREGATE_COST_STATUS_TONES: Record<string, string> = {
  known: 'text-muted',
  partial: 'text-warn',
  unknown: 'text-muted',
  none: 'text-dim',
};

type AggregateColumn = ColumnDef<typeof dataTableFeatures, AiAggregate>;

const aggregateColumns: AggregateColumn[] = [
  {
    header: '聚合名',
    meta: { mobileLabel: '聚合' },
    cell: ({ row }) => (
      <span className="block max-w-[180px] truncate text-label font-semibold text-text">
        {row.original.aggregate}
      </span>
    ),
  },
  {
    header: '请求',
    meta: { mobileLabel: '请求', align: 'right' },
    cell: ({ row }) => (
      <span className="font-mono text-meta text-text num">
        {formatNumber(row.original.requests)}
      </span>
    ),
  },
  {
    header: '失败',
    meta: { mobileLabel: '失败', align: 'right' },
    cell: ({ row }) => (
      <span className="font-mono text-meta text-danger num">
        {formatNumber(row.original.errors)}
      </span>
    ),
  },
  {
    header: 'Token 合计',
    meta: { mobileLabel: 'Token 合计', align: 'right' },
    cell: ({ row }) => (
      <span className="font-mono text-meta text-text-soft num">
        {formatCompact(row.original.totalTokens)}
      </span>
    ),
  },
  {
    header: '预估费用',
    meta: { mobileLabel: '预估费用', align: 'right' },
    cell: ({ row }) => {
      const { estimatedCost, costStatus, costPartial } = row.original;
      if (costStatus === 'unknown') {
        return <span className="font-mono text-meta text-muted">费用未知</span>;
      }
      return (
        <span className="font-mono text-meta text-text-soft num">
          {formatCost(estimatedCost)}
          {costPartial ? <span className="ml-1 text-warn">下限</span> : null}
        </span>
      );
    },
  },
  {
    header: '费用状态',
    meta: { mobileLabel: '费用状态', align: 'right', hideOnMobile: true },
    cell: ({ row }) => (
      <span
        className={cn(
          'whitespace-nowrap text-meta',
          AGGREGATE_COST_STATUS_TONES[row.original.costStatus] || 'text-muted',
        )}
      >
        {AGGREGATE_COST_STATUS_LABELS[row.original.costStatus] || row.original.costStatus}
      </span>
    ),
  },
  {
    header: '最近调用',
    meta: { mobileLabel: '最近调用', align: 'right' },
    cell: ({ row }) => (
      <span className="whitespace-nowrap text-meta text-muted">
        {formatDateTime(row.original.lastAt)}
      </span>
    ),
  },
];

export function AiAggregatesTable({
  aggregates,
  unattributed,
}: {
  aggregates: AiAggregate[];
  unattributed: number;
}) {
  return (
    <SectionPanel title="聚合明细" meta={`${aggregates.length} 个聚合`}>
      <DataTable
        columns={aggregateColumns}
        data={aggregates}
        getRowId={(row) => row.aggregateKey}
        empty={<span className="text-meta text-muted">当前范围没有可归属的聚合。</span>}
        ariaLabel="AI 聚合明细"
        caption="AI 聚合明细，包含请求、失败、Token 合计、预估费用与最近调用"
        testId="ai-aggregates-table"
      />
      <p className="mt-2 text-meta text-muted">
        {unattributed > 0
          ? `另有 ${formatNumber(unattributed)} 次请求无法归属到聚合，未计入本表。`
          : '未归属请求不进入聚合明细。'}
      </p>
    </SectionPanel>
  );
}
