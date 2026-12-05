import * as React from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { Badge, type BadgeProps } from '@/components/ui/badge';
import { DataTable } from '@/components/common/data-table';
import type { dataTableFeatures } from '@/components/common/data-table-features';
import { PageToolbar } from '@/components/common/page-toolbar';
import { SearchInput } from '@/components/common/search-input';
import type { AuditLogQuery } from '@/lib/contracts/generated';
import { formatDateTime } from '@/lib/format';
import { AuditLogDetail } from './audit-log-detail';
import {
  AUDIT_RANGES,
  auditActionLabel,
  auditActionTone,
  targetTypeLabel,
  type AuditRange,
} from './logs-labels';
import { useAuditLogs } from './logs-queries';
import {
  enumParam,
  pageParam,
  pagePatch,
  stringParam,
  useLogsSearch,
  type LogsSearch,
} from './logs-url';
import { LogsPager } from './logs-pager';
import { auditSummary, type AuditLog } from './log-model';
import { RangeChips } from './range-chips';

type AuditColumn = ColumnDef<typeof dataTableFeatures, AuditLog>;

const TONE_MAP: Record<string, BadgeProps['tone']> = {
  success: 'success',
  warn: 'warn',
  danger: 'danger',
  neutral: 'neutral',
};

function compact(value: string, max = 60): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function summaryCell(log: AuditLog): string {
  const summary = auditSummary(log);
  if (!summary) return '—';
  return `${log.snapshot ? '快照 · ' : ''}${compact(summary)}`;
}

const auditColumns: AuditColumn[] = [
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
    header: '操作',
    meta: { mobileLabel: '操作' },
    cell: ({ row }) => (
      <Badge tone={TONE_MAP[auditActionTone(row.original.action)] || 'neutral'}>
        {auditActionLabel(row.original.action)}
      </Badge>
    ),
  },
  {
    header: '对象',
    meta: { mobileLabel: '对象' },
    cell: ({ row }) => (
      <div className="min-w-0">
        <div className="truncate text-label font-semibold text-text">
          {row.original.targetName || '—'}
        </div>
        <div className="truncate text-meta text-muted">
          {targetTypeLabel(row.original.targetType)}
        </div>
      </div>
    ),
  },
  {
    header: '详情',
    meta: { mobileLabel: '详情' },
    cell: ({ row }) => (
      <span className="block max-w-[260px] truncate text-meta text-text-soft">
        {summaryCell(row.original)}
      </span>
    ),
  },
  {
    header: '账号',
    meta: { mobileLabel: '账号' },
    cell: ({ row }) => (
      <span className="text-meta text-text-soft">{row.original.username || '—'}</span>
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

function auditFilterRow({
  range,
  q,
  total,
  patch,
}: {
  range: AuditRange;
  q: string;
  total?: number;
  patch: LogsSearch['patch'];
}) {
  return (
    <PageToolbar ariaLabel="操作日志筛选">
      <RangeChips
        value={range}
        options={AUDIT_RANGES}
        onChange={(value) => patch({ range: value === '7d' ? null : value, page: null })}
      />
      <SearchInput
        id="audit-log-search"
        value={q}
        onChange={(value) => patch({ auditQ: value || null, page: null }, { replace: true })}
        debounceMs={320}
        placeholder="搜索操作、对象、字段或账号"
        label="搜索操作日志"
        className="min-w-[220px] lg:max-w-[360px]"
      />
      {typeof total === 'number' ? (
        <span className="text-meta text-muted">结果 {total} 条</span>
      ) : null}
    </PageToolbar>
  );
}

export function AuditLogsTab() {
  const { params, patch } = useLogsSearch();
  const range = enumParam(params, 'range', AUDIT_RANGES, '7d');
  const q = stringParam(params, 'auditQ');
  const page = pageParam(params);
  const [selected, setSelected] = React.useState<AuditLog | null>(null);

  const queryParams: AuditLogQuery = { range, q: q || undefined, page, pageSize: 50 };
  const query = useAuditLogs(queryParams);
  const data = query.data;

  return (
    <div className="flex flex-col gap-3" data-testid="tab-audit">
      {auditFilterRow({ range, q, total: data?.total, patch })}
      <div className="rounded-lg border border-border-soft bg-surface p-3">
        <DataTable
          columns={auditColumns}
          data={data?.items ?? []}
          isLoading={query.isLoading}
          error={query.isError ? query.error : null}
          onRetry={() => void query.refetch()}
          getRowId={(row) => String(row.id)}
          onRowOpen={setSelected}
          rowLabel={(row) => `操作日志 #${row.id}`}
          empty={<span className="text-meta text-muted">当前筛选条件下没有操作记录。</span>}
          ariaLabel="操作日志"
          caption="操作日志，包含操作、对象、详情、账号与来源"
          testId="audit-logs-table"
        />
        {data ? (
          <div className="mt-3">
            <LogsPager
              total={data.total}
              page={data.page}
              pageCount={data.totalPages}
              onPageChange={(next) => patch(pagePatch(next))}
            />
          </div>
        ) : null}
      </div>
      <p className="text-meta text-muted">
        不提供导出、清空或级别筛选。密码、密钥、完整 URL、请求头和正文不会保存；操作日志固定保留 365
        天，字段变更中的密钥只显示「已设置 / 已更新 / 已清除」。
      </p>
      <AuditLogDetail log={selected} onOpenChange={(open) => !open && setSelected(null)} />
    </div>
  );
}
