import { useEffect, useMemo, useState } from 'react';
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
  normalizeValidation,
  type ValidationFinding,
  type ValidationView,
} from './validation-model';

const FINDINGS_PAGE_SIZE = 50;

function FindingRow({ item }: { item: ValidationFinding }) {
  return (
    <li className="px-3 py-2" data-testid="validation-finding-item">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-body text-text">{item.name || item.slug || '未命名资源'}</span>
        {item.kind ? <span className="font-mono text-meta text-dim">{item.kind}</span> : null}
        {item.errors.length ? (
          <span className="text-meta text-danger">{item.errors.length} 错误</span>
        ) : null}
        {item.warnings.length ? (
          <span className="text-meta text-warn">{item.warnings.length} 警告</span>
        ) : null}
      </div>
      <ul className="mt-1 flex flex-col gap-0.5">
        {item.errors.map((message, index) => (
          <li key={`e-${index}`} className="break-all text-meta text-danger">
            {message}
          </li>
        ))}
        {item.warnings.map((message, index) => (
          <li key={`w-${index}`} className="break-all text-meta text-warn">
            {message}
          </li>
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
  setPage,
}: {
  data: ValidationView;
  setPage: (page: number) => void;
}) {
  if (!data.items.length) return <EmptyState compact title="没有问题资源。" />;
  return (
    <>
      <ul className="sd-scroll-x flex flex-col divide-y divide-border-soft rounded-sm border border-border-soft">
        {data.items.map((item) => (
          <FindingRow key={`${item.kind}:${item.slug || item.name}`} item={item} />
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
      <SearchInput
        id="validation-findings-search"
        value={query}
        onChange={(value) => {
          setQuery(value);
          setPage(1);
        }}
        placeholder="搜索问题资源"
        label="搜索问题资源"
        className="max-w-[320px]"
      />
      {result.isPending || recovering ? (
        <LoadingState variant="table" rows={6} label="正在加载问题资源" />
      ) : null}
      {result.isError && !result.data ? (
        <ErrorState error={result.error} compact onRetry={() => void result.refetch()} />
      ) : null}
      {data && !result.isPending && !recovering ? (
        <FindingsResults data={data} setPage={setPage} />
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
