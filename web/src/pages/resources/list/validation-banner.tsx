import { useState } from 'react';
import { CircleAlert, TriangleAlert } from 'lucide-react';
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
  issuePrefix,
  normalizeValidation,
  validationStatus,
  type ValidationFinding,
  type ValidationIssueLevel,
  type ValidationSummaryView,
  type ValidationStatus,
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

function PreviewIssue({ level, message }: { level: ValidationIssueLevel; message: string }) {
  const Icon = level === 'error' ? CircleAlert : TriangleAlert;
  const tone = level === 'error' ? 'text-danger' : 'text-warn';
  return (
    <span className={`flex min-w-0 items-start gap-1 ${tone}`}>
      <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 break-words [overflow-wrap:anywhere]">
        <span className="font-medium">{issuePrefix(level)}</span>
        <span>{message}</span>
      </span>
    </span>
  );
}

function PreviewRow({ item }: { item: ValidationFinding }) {
  return (
    <li className="flex min-w-0 flex-col gap-0.5 break-words [overflow-wrap:anywhere]">
      <span className="text-text">{item.name || item.slug || '未命名'}</span>
      {item.errors[0] ? <PreviewIssue level="error" message={item.errors[0]} /> : null}
      {item.warnings[0] ? <PreviewIssue level="warning" message={item.warnings[0]} /> : null}
    </li>
  );
}

function ValidationFindings({ data, onViewAll }: { data: ValidationView; onViewAll: () => void }) {
  const items = data.items
    .filter((item) => item.errors.length || item.warnings.length)
    .slice(0, BANNER_PAGE_SIZE);
  if (!items.length) return null;
  const more = data.summary.withIssues > BANNER_PAGE_SIZE;
  return (
    <div
      className="mt-1.5 flex min-w-0 flex-col gap-1 text-meta text-muted"
      data-testid="validation-findings-preview"
    >
      <details className="min-w-0" data-testid="validation-details">
        <summary className="flex min-h-10 cursor-pointer select-none items-center">
          {more ? (
            <TruncationNote testId="validation-preview-truncated">
              查看问题资源（前 {BANNER_PAGE_SIZE} 条，共 {data.summary.withIssues} 条）
            </TruncationNote>
          ) : (
            `查看问题资源（共 ${data.summary.withIssues} 条）`
          )}
        </summary>
        <ul className="mt-1 flex flex-col gap-1">
          {items.map((item, index) => (
            <PreviewRow key={`${item.kind}:${item.slug || item.name}:${index}`} item={item} />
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

function SummaryCounts({ summary }: { summary: ValidationSummaryView }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5 text-meta">
      <Badge tone="warn" outlined>
        {summary.withIssues} 个资源有问题
      </Badge>
      <span className="text-danger">{summary.errors} 个错误</span>
      <span className="text-warn">{summary.warnings} 个警告</span>
    </span>
  );
}

function ValidationStatusSpans({
  status,
  summary,
  checkedAt,
  error,
}: {
  status: ValidationStatus;
  summary: ValidationSummaryView;
  checkedAt: string | null | undefined;
  error: unknown;
}) {
  if (status === 'ok') {
    return <span className="text-meta text-muted">{summary.resources} 个资源全部通过</span>;
  }
  if (status === 'issues') {
    return <SummaryCounts summary={summary} />;
  }
  if (status === 'error') {
    return (
      <span role="alert" className="min-w-0 flex-1 truncate text-meta text-danger">
        {errorMessage(error)}
      </span>
    );
  }
  if (status === 'idle' && checkedAt) {
    return <span className="text-meta text-muted">{formatDateTime(checkedAt)}</span>;
  }
  return null;
}

function ValidationBannerActions({
  checkedAt,
  status,
  isFetching,
  onRetry,
}: {
  checkedAt: string | null | undefined;
  status: ValidationStatus;
  isFetching: boolean;
  onRetry: () => void;
}) {
  return (
    <span className="ml-auto flex flex-wrap items-center gap-2">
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
  const loading = query.isPending || (query.isFetching && !query.data);
  const status = validationStatus({ data, loading, error: Boolean(query.error) });
  const summary = data?.summary ?? {
    resources: 0,
    clean: 0,
    withIssues: 0,
    errors: 0,
    warnings: 0,
  };
  return (
    <div
      className="rounded-md border border-border-soft bg-surface px-3 py-2"
      data-testid="validation-banner"
      aria-busy={status === 'busy'}
    >
      <div className="flex flex-wrap items-center gap-2">
        <StatusLamp
          status={status === 'issues' ? 'warn' : status}
          label={`资源格式校验 · ${STATUS_LABELS[status]}`}
        />
        <ValidationStatusSpans
          status={status}
          summary={summary}
          checkedAt={null}
          error={query.error}
        />
        <ValidationBannerActions
          checkedAt={null}
          status={status}
          isFetching={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      </div>
      {status === 'issues' && data ? (
        <ValidationFindings data={data} onViewAll={() => setFindingsOpen(true)} />
      ) : null}
      <ValidationFindingsDialog open={findingsOpen} onOpenChange={setFindingsOpen} />
    </div>
  );
}
