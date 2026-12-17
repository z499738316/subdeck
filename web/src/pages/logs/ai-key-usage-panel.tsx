/*
 * AI 用量页「按访问密钥」面板（02 §2.2.1）：聚合筛选 + CSV 导出、归属对账、
 * 服务端分页表格与空/加载/错误态、脚注说明。分页由 ListPagination 承担。
 */
import * as React from 'react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { DataTable } from '@/components/common/data-table';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { ListPagination } from '@/components/common/list-pagination';
import { LoadingState } from '@/components/common/loading-state';
import { SectionPanel } from '@/components/common/section-panel';
import { keyUsageColumns } from './ai-key-usage-columns';
import {
  buildKeyUsageQuery,
  keyAggregateOptions,
  keyUsageExportQuery,
  keyUsageMetaText,
  type AiKeyUsageData,
  type KeyAggregateOption,
} from './ai-key-usage-model';
import { AiUsageExportButton } from './ai-usage-export-button';
import { useAiUsageKeys } from './logs-queries';
import { pageParam, pagePatch, positiveIntParam, useLogsSearch, type LogsSearch } from './logs-url';
import type { AiAggregate } from './traffic-model';

export interface AiKeyUsageSectionProps {
  range: '24h' | '7d' | '30d';
  aggregates: readonly Pick<AiAggregate, 'aggregateId' | 'aggregate'>[];
  owned?: boolean;
}

function KeyUsageAggregateSelect({
  options,
  value,
  onChange,
}: {
  options: readonly KeyAggregateOption[];
  value: number | null;
  onChange: (value: string) => void;
}) {
  const selected = value === null ? null : options.find((option) => option.id === value);
  const title = value === null ? '全部聚合' : selected?.label || `#${value}`;
  return (
    <div className="w-full min-w-0 sm:w-auto sm:min-w-[180px] sm:max-w-[260px]">
      <Select value={value === null ? '__all__' : String(value)} onValueChange={onChange}>
        <SelectTrigger aria-label="筛选聚合" title={title} className="w-full">
          <SelectValue className="truncate" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__all__">全部聚合</SelectItem>
          {options.map((option) => (
            <SelectItem key={option.id} value={String(option.id)} title={option.title}>
              <span className="truncate">{option.label}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function KeyUsageActions({
  options,
  aggregateId,
  onAggregate,
  range,
  canExport,
}: {
  options: readonly KeyAggregateOption[];
  aggregateId: number | null;
  onAggregate: (value: string) => void;
  range: '24h' | '7d' | '30d';
  canExport: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <KeyUsageAggregateSelect options={options} value={aggregateId} onChange={onAggregate} />
      <AiUsageExportButton
        section="keys"
        query={keyUsageExportQuery(range, aggregateId)}
        canExport={canExport}
        sectionLabel="按访问密钥"
      />
    </div>
  );
}

function KeyUsageEmpty() {
  return (
    <EmptyState
      compact
      testId="ai-keys-empty"
      title="当前范围没有密钥用量"
      description="切换范围或聚合筛选；历史请求汇总为「未归属（历史）」。"
    />
  );
}

function KeyUsageTable({
  data,
  onPageChange,
}: {
  data: AiKeyUsageData;
  onPageChange: (page: number) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <DataTable
        columns={keyUsageColumns}
        data={data.items}
        getRowId={(row) => row.rowKey}
        empty={<span className="text-meta text-muted">当前页没有密钥用量。</span>}
        ariaLabel="AI 按访问密钥用量"
        caption="AI 按访问密钥用量，包含聚合、访问密钥、请求、Token、缓存、单位用量、费用与费用状态"
        testId="ai-keys-table"
        tableClassName="min-w-[1080px]"
      />
      <ListPagination
        total={data.total}
        page={data.page}
        pageSize={data.pageSize}
        pageCount={data.totalPages}
        unit="行"
        testId="ai-usage-keys-pagination"
        onPageChange={onPageChange}
      />
    </div>
  );
}

function KeyUsageContent({
  data,
  loading,
  error,
  onRetry,
  onPageChange,
}: {
  data: AiKeyUsageData | undefined;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  onPageChange: (page: number) => void;
}) {
  if (loading) return <LoadingState variant="table" rows={5} label="正在读取密钥用量" />;
  if (error) return <ErrorState compact title="密钥用量读取失败" error={error} onRetry={onRetry} />;
  if (!data) return null;
  if (data.total === 0) return <KeyUsageEmpty />;
  return <KeyUsageTable data={data} onPageChange={onPageChange} />;
}

function KeyUsageFootnotes() {
  return (
    <div className="mt-2 flex flex-col gap-1">
      <p className="text-meta text-muted">
        未归属（历史）按聚合汇总，不回填归属；密钥删除后保留历史行。
      </p>
      <p className="text-meta text-muted">
        含失败、499 与网关 429；不含鉴权失败、探活、/v1/models 与视频查询/下载；重试与切换只计 1
        次请求。
      </p>
      <p className="text-meta text-muted">
        Token 与费用口径同上方；count_tokens 计入请求，不计 Token 与费用。
      </p>
    </div>
  );
}

function useKeyPageCorrection(
  data: AiKeyUsageData | undefined,
  success: boolean,
  page: number,
  params: URLSearchParams,
  patch: LogsSearch['patch'],
) {
  React.useEffect(() => {
    if (!data || !success) return;
    if (data.total === 0) {
      if (params.get('keyPage') !== null) patch({ keyPage: null }, { replace: true });
      return;
    }
    const lastPage = Math.max(1, data.totalPages);
    if (page > lastPage) patch(pagePatch(lastPage, 'keyPage'), { replace: true });
  }, [data, success, page, params, patch]);
}

export function AiKeyUsageSection({ range, aggregates, owned = true }: AiKeyUsageSectionProps) {
  const { params, patch } = useLogsSearch();
  const aggregateId = positiveIntParam(params, 'keyAggregate');
  const page = pageParam(params, 'keyPage');
  const query = useAiUsageKeys(buildKeyUsageQuery(range, aggregateId, page), owned);
  const data = query.data;
  const loading = query.isLoading;
  const error = query.isError ? query.error : null;
  const canExport = Boolean(data) && !loading && !error && (data?.total ?? 0) > 0;
  const options = keyAggregateOptions(aggregates, data?.items ?? [], aggregateId);
  const meta = keyUsageMetaText(data, loading, Boolean(error));
  const sectionRef = React.useRef<HTMLDivElement>(null);
  useKeyPageCorrection(data, query.isSuccess, page, params, patch);
  const onPageChange = (next: number) => {
    patch(pagePatch(next, 'keyPage'));
    sectionRef.current?.scrollIntoView?.({ block: 'start' });
  };
  const onAggregate = (value: string) => {
    const next = value === '__all__' ? null : Number(value);
    const valid = next === null || (Number.isSafeInteger(next) && next >= 1);
    patch({ keyAggregate: valid ? next : null, keyPage: null });
  };
  return (
    <div ref={sectionRef}>
      <SectionPanel
        title="按访问密钥"
        meta={meta}
        actions={
          <KeyUsageActions
            options={options}
            aggregateId={aggregateId}
            onAggregate={onAggregate}
            range={range}
            canExport={canExport}
          />
        }
      >
        <KeyUsageContent
          data={data}
          loading={loading}
          error={error}
          onRetry={() => void query.refetch()}
          onPageChange={onPageChange}
        />
        <KeyUsageFootnotes />
      </SectionPanel>
    </div>
  );
}
