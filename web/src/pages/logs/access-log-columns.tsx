import type { ColumnDef } from '@tanstack/react-table';
import { Badge } from '@/components/ui/badge';
import type { dataTableFeatures } from '@/components/common/data-table-features';
import { formatBytes, formatDateTime, formatMs, formatNumber } from '@/lib/format';
import { accessKindLabel } from './logs-labels';
import { accessKeyLabel, type AccessLog } from './log-model';

export type AccessColumn = ColumnDef<typeof dataTableFeatures, AccessLog>;

function statusBadge(status: number) {
  if (!status) return <Badge tone="neutral">—</Badge>;
  return status < 400 ? (
    <Badge tone="success">{status}</Badge>
  ) : (
    <Badge tone="danger">{status}</Badge>
  );
}

function summaryText(log: AccessLog): string {
  if (log.kind !== 'ai') return log.path || log.variant || '—';
  const bits: string[] = [];
  if (log.model) bits.push(log.model);
  if (log.inputTokens || log.outputTokens) {
    bits.push(`↓${formatNumber(log.inputTokens)} ↑${formatNumber(log.outputTokens)}`);
  }
  if (log.isStream) bits.push('流式');
  if (log.firstByteMs) bits.push(`首字 ${formatMs(log.firstByteMs)}`);
  return bits.join(' · ') || log.path || '—';
}

export const accessColumns: AccessColumn[] = [
  {
    header: 'ID',
    meta: { mobileLabel: 'ID', hideOnMobile: true },
    cell: ({ row }) => <span className="font-mono text-meta text-dim">#{row.original.id}</span>,
  },
  {
    header: '时间',
    meta: { mobileLabel: '时间' },
    cell: ({ row }) => (
      <span className="whitespace-nowrap text-meta">{formatDateTime(row.original.createdAt)}</span>
    ),
  },
  {
    header: '类型',
    meta: { mobileLabel: '类型' },
    cell: ({ row }) => <Badge tone="neutral">{accessKindLabel(row.original.kind)}</Badge>,
  },
  {
    header: '目标',
    meta: { mobileLabel: '目标' },
    cell: ({ row }) => (
      <div className="min-w-0">
        <div className="truncate text-label font-semibold text-text">
          {row.original.targetName || '—'}
        </div>
        <div className="truncate font-mono text-meta text-muted">{row.original.slug || '—'}</div>
      </div>
    ),
  },
  {
    header: '访问密钥',
    meta: { mobileLabel: '访问密钥', hideOnMobile: true },
    cell: ({ row }) => {
      const { accessKeyId, accessKeyName, accessKeyMask } = row.original;
      const title = accessKeyLabel(accessKeyId, accessKeyName, accessKeyMask);
      return (
        <span
          className="block max-w-[160px] truncate text-meta text-text-soft"
          title={title || undefined}
        >
          <span className="block truncate" title={title || undefined}>
            {accessKeyName || '—'}
          </span>
          {accessKeyMask ? (
            <span className="block truncate font-mono text-hint text-dim" title={accessKeyMask}>
              {accessKeyMask}
            </span>
          ) : null}
        </span>
      );
    },
  },
  {
    header: '摘要',
    meta: { mobileLabel: '摘要' },
    cell: ({ row }) => (
      <span className="block max-w-[260px] truncate text-meta text-text-soft">
        {summaryText(row.original)}
      </span>
    ),
  },
  {
    header: '状态',
    meta: { mobileLabel: '状态' },
    cell: ({ row }) => statusBadge(row.original.status),
  },
  {
    header: '流量',
    meta: { mobileLabel: '流量', align: 'right' },
    cell: ({ row }) => (
      <span className="font-mono text-meta text-text-soft num">
        {formatBytes(row.original.bytes)}
      </span>
    ),
  },
  {
    header: '耗时',
    meta: { mobileLabel: '耗时', align: 'right' },
    cell: ({ row }) => (
      <span className="whitespace-nowrap font-mono text-meta text-text-soft num">
        {formatMs(row.original.durationMs)}
      </span>
    ),
  },
  {
    header: '来源',
    meta: { mobileLabel: '来源' },
    cell: ({ row }) => (
      <div className="min-w-0 max-w-[180px]">
        <div className="font-mono text-meta text-text-soft">{row.original.ip || '—'}</div>
        <div className="truncate text-meta text-dim">{row.original.userAgent || '—'}</div>
      </div>
    ),
  },
];
