import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { StatusLamp } from '@/components/common/status-lamp';
import { TruncationNote } from '@/components/common/truncation-note';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import { queryKeys } from '@/lib/query-keys';
import { ValidationFindingsDialog } from './validation-findings-dialog';
import {
  normalizeValidation,
  validationStatus,
  type ValidationFinding,
  type ValidationSummaryView,
  type ValidationView,
} from './validation-model';

const BANNER_PAGE_SIZE = 5;

const STATUS_LABELS = {
  idle: '未校验',
  busy: '校验中…',
  ok: '全部通过',
  issues: '发现问题',
  error: '校验失败',
} as const;

function ValidationFindings({ data, onViewAll }: { data: ValidationView; onViewAll: () => void }) {
  const items = data.items.filter((item) => item.errors.length || item.warnings.length).slice(0, 5);
  if (!items.length) return null;
  const more = data.summary.withIssues > BANNER_PAGE_SIZE;
  return (
    <div
      className="mt-1.5 flex flex-col gap-1 text-meta text-muted"
      data-testid="validation-findings-preview"
    >
      <details className="min-w-0" data-testid="validation-details">
        <summary className="cursor-pointer select-none">
          {more ? (
            <TruncationNote testId="validation-preview-truncated">
              查看问题资源（前 5 条，共 {data.summary.withIssues} 条）
            </TruncationNote>
          ) : (
            `查看问题资源（共 ${data.summary.withIssues} 条）`
          )}
        </summary>
        <ul className="mt-1 flex flex-col gap-1">
          {items.map((item: ValidationFinding) => (
            <li key={`${item.kind}:${item.slug || item.name}`} className="break-all">
              <span className="text-text">{item.name || item.slug || '未命名'}</span>
              {item.errors[0] ? <span className="text-danger"> · {item.errors[0]}</span> : null}
              {item.warnings[0] ? <span className="text-warn"> · {item.warnings[0]}</span> : null}
            </li>
          ))}
        </ul>
      </details>
      {more ? (
        <div>
          <Button
            size="sm"
            variant="secondary"
            data-testid="action-view-all-validation"
            onClick={onViewAll}
          >
            查看全部问题
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function validationStatusSpans({
  status,
  summary,
  checkedAt,
  error,
}: {
  status: keyof typeof STATUS_LABELS;
  summary: ValidationSummaryView;
  checkedAt: string | null | undefined;
  error: unknown;
}) {
  return (
    <>
      {status === 'ok' ? (
        <span className="text-meta text-muted">{summary.resources} 个资源全部通过</span>
      ) : null}
      {status === 'issues' ? (
        <span className="flex items-center gap-1.5 text-meta">
          <Badge tone="warn" outlined>
            {summary.withIssues} 个资源有问题
          </Badge>
          {summary.errors ? <span className="text-danger">{summary.errors} 个错误</span> : null}
          {summary.warnings ? <span className="text-warn">{summary.warnings} 个警告</span> : null}
        </span>
      ) : null}
      {status === 'error' ? (
        <span className="min-w-0 flex-1 truncate text-meta text-danger">{errorMessage(error)}</span>
      ) : null}
      {status === 'idle' && checkedAt ? (
        <span className="text-meta text-muted">{formatDateTime(checkedAt)}</span>
      ) : null}
    </>
  );
}

function validationBannerActions({
  checkedAt,
  status,
  isFetching,
  onRetry,
}: {
  checkedAt: string | null | undefined;
  status: keyof typeof STATUS_LABELS;
  isFetching: boolean;
  onRetry: () => void;
}) {
  return (
    <span className="ml-auto flex items-center gap-2">
      {checkedAt ? (
        <span className="hidden text-meta text-muted sm:inline">
          上次 {formatDateTime(checkedAt)}
        </span>
      ) : null}
      <Button
        size="sm"
        variant="ghost"
        data-testid="action-run-validation"
        loading={isFetching}
        loadingLabel="校验中…"
        onClick={onRetry}
      >
        {status === 'error' ? '重试' : '运行校验'}
      </Button>
    </span>
  );
}

export function ValidationBanner() {
  const [findingsOpen, setFindingsOpen] = useState(false);
  const query = useQuery({
    queryKey: queryKeys.validation({ pageSize: BANNER_PAGE_SIZE }),
    queryFn: ({ signal }) => api.validateResources({ pageSize: BANNER_PAGE_SIZE }, signal),
    staleTime: 60_000,
    retry: false,
  });
  const data = query.data ? normalizeValidation(query.data) : null;
  const status = validationStatus({
    data,
    loading: query.isPending,
    error: Boolean(query.error),
  });
  const { summary } = data ?? {
    summary: { resources: 0, clean: 0, withIssues: 0, errors: 0, warnings: 0 },
  };
  return (
    <div
      className="rounded-md border border-border-soft bg-surface px-3 py-2"
      data-testid="validation-banner"
    >
      <div className="flex flex-wrap items-center gap-2">
        <StatusLamp
          status={status === 'issues' ? 'warn' : status}
          label={`资源格式校验 · ${STATUS_LABELS[status]}`}
        />
        {validationStatusSpans({ status, summary, checkedAt: null, error: query.error })}
        {validationBannerActions({
          checkedAt: null,
          status,
          isFetching: query.isFetching,
          onRetry: () => void query.refetch(),
        })}
      </div>
      {status === 'issues' && data ? (
        <ValidationFindings data={data} onViewAll={() => setFindingsOpen(true)} />
      ) : null}
      <ValidationFindingsDialog open={findingsOpen} onOpenChange={setFindingsOpen} />
    </div>
  );
}
