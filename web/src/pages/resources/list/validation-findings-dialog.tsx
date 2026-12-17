import { useEffect, useMemo, useState } from 'react';
import { CircleAlert, TriangleAlert } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { ListPagination } from '@/components/common/list-pagination';
import { LoadingState } from '@/components/common/loading-state';
import { SearchInput } from '@/components/common/search-input';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import {
  issuePrefix,
  normalizeValidation,
  validationSummaryText,
  type ValidationFinding,
  type ValidationIssueLevel,
  type ValidationView,
} from './validation-model';

const FINDINGS_PAGE_SIZE = 50;

function FindingIssueLine({ level, message }: { level: ValidationIssueLevel; message: string }) {
  const Icon = level === 'error' ? CircleAlert : TriangleAlert;
  const tone = level === 'error' ? 'text-danger' : 'text-warn';
  return (
    <li className={`flex min-w-0 items-start gap-1 break-all text-meta ${tone}`}>
      <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 break-all">
        <span className="font-medium">{issuePrefix(level)}</span>
        <span>{message}</span>
      </span>
    </li>
  );
}

function FindingCounts({ item }: { item: ValidationFinding }) {
  return (
    <span className="flex flex-wrap items-center gap-2 text-meta">
      {item.errors.length ? (
        <span className="inline-flex items-center gap-1 text-danger">
          <CircleAlert aria-hidden className="size-3.5 shrink-0" />
          {item.errors.length} 错误
        </span>
      ) : null}
      {item.warnings.length ? (
        <span className="inline-flex items-center gap-1 text-warn">
          <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
          {item.warnings.length} 警告
        </span>
      ) : null}
    </span>
  );
}

function FindingRow({ item }: { item: ValidationFinding }) {
  return (
    <li className="min-w-0 px-3 py-2" data-testid="validation-finding-item">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 break-words text-body text-text">
          {item.name || item.slug || '未命名资源'}
        </span>
        {item.kind ? <span className="font-mono text-meta text-dim">{item.kind}</span> : null}
        <FindingCounts item={item} />
      </div>
      <ul className="mt-1 flex flex-col gap-0.5">
        {item.errors.map((message, index) => (
          <FindingIssueLine key={`e-${index}`} level="error" message={message} />
        ))}
        {item.warnings.map((message, index) => (
          <FindingIssueLine key={`w-${index}`} level="warning" message={message} />
        ))}
      </ul>
    </li>
  );
}

function useValidationFindingsQuery(open: boolean, page: number, query: string) {
  const params = useMemo(() => {
    const next: Record<string, unknown> = { page, pageSize: FINDINGS_PAGE_SIZE };
    const q = query.trim();
    if (q) next.q = q;
    return next;
  }, [page, query]);
  const result = useQuery({
    queryKey: queryKeys.validation(params),
    queryFn: ({ signal }) => api.validateResources(params, signal),
    enabled: open,
    retry: false,
  });
  const data = result.data ? normalizeValidation(result.data) : null;
  return { result, data };
}

function useFindingsPageRecovery(
  open: boolean,
  pagination: ValidationView['pagination'] | null,
  page: number,
  setPage: (page: number) => void,
): void {
  useEffect(() => {
    if (!open || !pagination) return;
    if (pagination.total > 0 && page > pagination.totalPages) setPage(pagination.totalPages);
    else if (pagination.total === 0 && page > 1) setPage(1);
  }, [open, pagination, page, setPage]);
}

function FindingsResults({
  data,
  query,
  setPage,
}: {
  data: ValidationView;
  query: string;
  setPage: (page: number) => void;
}) {
  if (!data.items.length) {
    return (
      <EmptyState
        compact
        title="没有问题资源。"
        description={query.trim() ? '换个关键词或清空搜索。' : undefined}
      />
    );
  }
  return (
    <>
      <ul className="sd-scroll-x flex min-w-0 flex-col divide-y divide-border-soft rounded-sm border border-border-soft">
        {data.items.map((item, index) => (
          <FindingRow key={`${item.kind}:${item.slug || item.name}:${index}`} item={item} />
        ))}
      </ul>
      {data.pagination.total > 0 ? (
        <ListPagination
          total={data.pagination.total}
          page={data.pagination.page}
          pageSize={data.pagination.pageSize}
          pageCount={data.pagination.totalPages}
          unit="个"
          onPageChange={setPage}
        />
      ) : null}
    </>
  );
}

function FindingsBody({
  query,
  setQuery,
  setPage,
  result,
  data,
  recovering,
}: {
  query: string;
  setQuery: (value: string) => void;
  setPage: (page: number) => void;
  result: ReturnType<typeof useValidationFindingsQuery>['result'];
  data: ValidationView | null;
  recovering: boolean;
}) {
  return (
    <DialogBody className="flex flex-col gap-3">
      {data ? (
        <p className="text-meta text-muted" data-testid="validation-findings-summary">
          {validationSummaryText(data.summary)}
        </p>
      ) : null}
      <SearchInput
        id="validation-findings-search"
        value={query}
        onChange={(value) => {
          setQuery(value);
          setPage(1);
        }}
        placeholder="搜索问题资源"
        label="搜索问题资源"
        debounceMs={250}
        className="w-full max-w-[320px] max-md:max-w-none"
      />
      {result.isPending || recovering ? (
        <LoadingState variant="table" rows={6} label="正在加载问题资源" />
      ) : null}
      {result.isError && !result.data ? (
        <ErrorState error={result.error} compact onRetry={() => void result.refetch()} />
      ) : null}
      {data && !result.isPending && !recovering ? (
        <FindingsResults data={data} query={query} setPage={setPage} />
      ) : null}
    </DialogBody>
  );
}

export function ValidationFindingsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState('');
  useEffect(() => {
    if (!open) {
      setPage(1);
      setQuery('');
    }
  }, [open]);

  const { result, data } = useValidationFindingsQuery(open, page, query);
  const pagination = data?.pagination ?? null;
  const recovering = Boolean(pagination && pagination.total > 0 && page > pagination.totalPages);
  useFindingsPageRecovery(open, pagination, page, setPage);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" className="max-w-[960px]" data-testid="dialog-validation-findings">
        <DialogHeader>
          <DialogTitle>问题资源</DialogTitle>
        </DialogHeader>
        <FindingsBody
          query={query}
          setQuery={setQuery}
          setPage={setPage}
          result={result}
          data={data}
          recovering={recovering}
        />
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
