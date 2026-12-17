/*
 * 「按访问密钥」表格列：聚合、访问密钥、请求、Token、缓存、单位用量、费用与费用状态。
 * 状态徽标都带文本；费用未知/部分估算不只靠颜色；每列提供 mobileLabel 供 390 卡片化。
 */
import type { ColumnDef } from '@tanstack/react-table';
import { Badge } from '@/components/ui/badge';
import type { dataTableFeatures } from '@/components/common/data-table-features';
import { formatCompact, formatCost, formatNumber } from '@/lib/format';
import {
  KEY_COST_STATUS,
  keyUsageIdentity,
  keyUsageUnitParts,
  type AiKeyUsageRow,
} from './ai-key-usage-model';

type KeyUsageColumn = ColumnDef<typeof dataTableFeatures, AiKeyUsageRow>;

function AggregateCell({ row }: { row: AiKeyUsageRow }) {
  const name = row.aggregateName || '—';
  return (
    <span className="block max-w-[180px] truncate text-label font-semibold text-text" title={name}>
      {name}
    </span>
  );
}

function KeyIdentityCell({ row }: { row: AiKeyUsageRow }) {
  const identity = keyUsageIdentity(row);
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
        <span
          className="min-w-0 max-w-[160px] truncate text-label font-semibold text-text"
          title={identity.name}
        >
          {identity.name}
        </span>
        <Badge tone={identity.tone}>{identity.status}</Badge>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-meta text-muted">
        <span className="min-w-0 max-w-[160px] truncate font-mono" title={identity.mask}>
          {identity.mask}
        </span>
        {identity.idText ? <span className="font-mono text-dim">{identity.idText}</span> : null}
      </div>
    </div>
  );
}

function RequestsCell({ row }: { row: AiKeyUsageRow }) {
  return (
    <div className="min-w-0">
      <div className="font-mono text-meta text-text num">{formatNumber(row.requests)}</div>
      <div className="whitespace-nowrap text-meta text-muted">
        计费 {formatNumber(row.billableRequests)} ·{' '}
        <span className={row.failures > 0 ? 'text-danger' : undefined}>
          失败 {formatNumber(row.failures)}
        </span>
      </div>
    </div>
  );
}

function TokenCell({ value }: { value: number }) {
  return (
    <span className="font-mono text-meta text-text-soft num" title={formatNumber(value)}>
      {formatCompact(value)}
    </span>
  );
}

function CacheCell({ row }: { row: AiKeyUsageRow }) {
  const title = `读 ${formatNumber(row.cacheReadTokens)} / 写 ${formatNumber(row.cacheWriteTokens)}`;
  return (
    <div className="font-mono text-meta text-text-soft num" title={title}>
      <div>读 {formatCompact(row.cacheReadTokens)}</div>
      <div>写 {formatCompact(row.cacheWriteTokens)}</div>
    </div>
  );
}

function UnitCell({ row }: { row: AiKeyUsageRow }) {
  const parts = keyUsageUnitParts(row);
  if (!parts.length) return <span className="text-meta text-muted">—</span>;
  return (
    <div className="min-w-0 text-meta text-text-soft" title={parts.join(' · ')}>
      {parts.map((part) => (
        <span key={part} className="block whitespace-nowrap">
          {part}
        </span>
      ))}
    </div>
  );
}

function CostCell({ row }: { row: AiKeyUsageRow }) {
  if (row.costStatus === 'unknown') {
    return <span className="font-mono text-meta text-muted">费用未知</span>;
  }
  if (row.cost === null) return <span className="text-meta text-muted">—</span>;
  return (
    <span className="font-mono text-meta text-text-soft num">
      {formatCost(row.cost)}
      {row.costStatus === 'partial' ? <span className="ml-1 text-warn">下限</span> : null}
    </span>
  );
}

function CostStatusCell({ row }: { row: AiKeyUsageRow }) {
  const meta = KEY_COST_STATUS[row.costStatus];
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      {meta ? (
        <Badge tone={meta.tone}>{meta.label}</Badge>
      ) : (
        <span className="text-meta text-muted">—</span>
      )}
      {row.costUnknown > 0 ? (
        <span className="text-meta text-muted">未知 {formatNumber(row.costUnknown)} 次</span>
      ) : null}
    </div>
  );
}

export const keyUsageColumns: KeyUsageColumn[] = [
  {
    header: '聚合',
    meta: { mobileLabel: '聚合' },
    cell: ({ row }) => <AggregateCell row={row.original} />,
  },
  {
    header: '访问密钥',
    meta: { mobileLabel: '访问密钥' },
    cell: ({ row }) => <KeyIdentityCell row={row.original} />,
  },
  {
    header: '请求',
    meta: { mobileLabel: '请求', align: 'right' },
    cell: ({ row }) => <RequestsCell row={row.original} />,
  },
  {
    header: '输入',
    meta: { mobileLabel: '输入', align: 'right' },
    cell: ({ row }) => <TokenCell value={row.original.inputTokens} />,
  },
  {
    header: '输出',
    meta: { mobileLabel: '输出', align: 'right' },
    cell: ({ row }) => <TokenCell value={row.original.outputTokens} />,
  },
  {
    header: '缓存',
    meta: { mobileLabel: '缓存', align: 'right' },
    cell: ({ row }) => <CacheCell row={row.original} />,
  },
  {
    header: '单位用量',
    meta: { mobileLabel: '单位用量' },
    cell: ({ row }) => <UnitCell row={row.original} />,
  },
  {
    header: '费用',
    meta: { mobileLabel: '费用', align: 'right' },
    cell: ({ row }) => <CostCell row={row.original} />,
  },
  {
    header: '费用状态',
    meta: { mobileLabel: '费用状态' },
    cell: ({ row }) => <CostStatusCell row={row.original} />,
  },
];
