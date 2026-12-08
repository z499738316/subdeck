import type * as React from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { DataTable } from '@/components/common/data-table';
import type { dataTableFeatures } from '@/components/common/data-table-features';
import { StatusChip } from '@/components/common/status-chip';
import type { AiSamplingSampleView } from '@/lib/contracts/generated';
import { formatDateTime } from '@/lib/format';
import {
  ENDPOINT_LABELS,
  PROTOCOL_LABELS,
  SAMPLING_ERROR_LABELS,
  abortStageLabel,
  formatMs,
  resultOf,
} from './ai-sampling-model';

type SampleColumn = ColumnDef<typeof dataTableFeatures, AiSamplingSampleView>;

function statusTone(status: number): 'success' | 'danger' | 'warn' | 'neutral' {
  if (status === 499) return 'warn';
  if (status >= 200 && status < 400) return 'success';
  if (status >= 400) return 'danger';
  return 'neutral';
}

function statusText(status: number): string {
  if (status === 499) return '499 中断';
  if (status >= 200 && status < 400) return `${status} 成功`;
  if (status >= 400) return `${status} 失败`;
  return String(status);
}

export const samplingColumns: SampleColumn[] = [
  {
    header: '时间',
    meta: { mobileLabel: '时间' },
    cell: ({ row }) => (
      <time dateTime={row.original.createdAt} className="whitespace-nowrap text-meta text-text">
        {formatDateTime(row.original.createdAt)}
      </time>
    ),
  },
  {
    header: '聚合',
    meta: { mobileLabel: '聚合' },
    cell: ({ row }) => (
      <span className="block max-w-[160px] truncate text-label font-semibold text-text">
        {row.original.aggregateName || '—'}
      </span>
    ),
  },
  {
    header: '资源/模型',
    meta: { mobileLabel: '资源/模型' },
    cell: ({ row }) => (
      <div className="min-w-0">
        <div className="max-w-[180px] truncate text-meta text-text-soft">
          {row.original.resourceName || '—'}
        </div>
        <div
          className="max-w-[180px] truncate font-mono text-meta text-dim"
          title={row.original.upstreamModel || row.original.clientModel}
        >
          {row.original.clientModel || '—'}
        </div>
      </div>
    ),
  },
  {
    header: '协议',
    meta: { mobileLabel: '协议', hideOnMobile: true },
    cell: ({ row }) => (
      <span className="text-meta text-muted">{PROTOCOL_LABELS[row.original.protocol] || '—'}</span>
    ),
  },
  {
    header: '流式',
    meta: { mobileLabel: '流式', hideOnMobile: true },
    cell: ({ row }) => (
      <span className="text-meta text-muted">{row.original.isStream ? '流式' : '非流式'}</span>
    ),
  },
  {
    header: '候选/尝试',
    meta: { mobileLabel: '候选/尝试', hideOnMobile: true },
    cell: ({ row }) => (
      <span
        className="whitespace-nowrap font-mono text-meta text-text-soft num"
        title={`候选 ${row.original.candidateIndex}，上游尝试 ${row.original.attempts}`}
      >
        {row.original.candidateIndex} / {row.original.attempts}
      </span>
    ),
  },
  {
    header: '客户端状态',
    meta: { mobileLabel: '客户端状态' },
    cell: ({ row }) => (
      <StatusChip tone={statusTone(row.original.clientStatus)}>
        {statusText(row.original.clientStatus)}
      </StatusChip>
    ),
  },
  {
    header: '上游状态',
    meta: { mobileLabel: '上游状态' },
    cell: ({ row }) => (
      <span className="text-meta text-muted">
        {row.original.upstreamStatus > 0 ? row.original.upstreamStatus : '—'}
      </span>
    ),
  },
  {
    header: '首字节/总耗时',
    meta: { mobileLabel: '首字节/总耗时' },
    cell: ({ row }) => (
      <span className="whitespace-nowrap font-mono text-meta text-muted num">
        {formatMs(row.original.firstByteMs)} / {formatMs(row.original.durationMs)}
      </span>
    ),
  },
  {
    header: 'Token',
    meta: { mobileLabel: 'Token' },
    cell: ({ row }) => (
      <div className="font-mono text-meta text-text-soft num">
        <div>
          ↓{row.original.inputTokens} ↑{row.original.outputTokens}
        </div>
        <div className="text-hint text-dim">
          缓存 R{row.original.cacheReadTokens} W{row.original.cacheWriteTokens}
        </div>
      </div>
    ),
  },
  {
    header: '错误类别',
    meta: { mobileLabel: '错误类别' },
    cell: ({ row }) =>
      row.original.errorCategory && row.original.errorCategory !== 'none' ? (
        <span className="whitespace-nowrap text-meta text-warn">
          {SAMPLING_ERROR_LABELS[row.original.errorCategory] || row.original.errorCategory}
        </span>
      ) : (
        <span className="text-meta text-dim">—</span>
      ),
  },
];

export function samplingRowLabel(row: AiSamplingSampleView): string {
  return `采样 ${formatDateTime(row.createdAt)} · ${row.aggregateName || '未知聚合'} · ${
    ENDPOINT_LABELS[row.endpointType] || row.endpointType || ''
  } · ${abortStageLabel(row.abortStage) || ''} · ${resultOf(row)}`;
}

export function SamplingList({
  data,
  isLoading,
  error,
  onRetry,
  onOpen,
  page,
  onPageChange,
  empty,
}: {
  data:
    | {
        items: AiSamplingSampleView[];
        total: number;
        page: number;
        totalPages: number;
      }
    | undefined;
  isLoading: boolean;
  error: unknown;
  onRetry: () => void;
  onOpen: (sample: AiSamplingSampleView) => void;
  page: number;
  onPageChange: (page: number) => void;
  empty: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-border-soft bg-surface p-3">
      <DataTable
        columns={samplingColumns}
        data={data?.items ?? []}
        isLoading={isLoading}
        error={error}
        onRetry={onRetry}
        getRowId={(row) => String(row.id)}
        onRowOpen={onOpen}
        rowLabel={(row) => `查看采样 ${formatDateTime(row.createdAt)}`}
        empty={empty}
        ariaLabel="AI 采样记录"
        caption="AI 采样记录，包含时间、聚合、资源与模型、协议、流式、候选/尝试、状态、耗时、Token 与错误类别"
        testId="ai-sampling-table"
        tableClassName="min-w-[1120px]"
        page={page}
        pageCount={data?.totalPages}
        onPageChange={onPageChange}
      />
    </div>
  );
}

export { statusText };
