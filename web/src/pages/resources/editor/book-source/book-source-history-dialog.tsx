import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { ListPagination } from '@/components/common/list-pagination';
import { LoadingState } from '@/components/common/loading-state';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatDateTime, formatNumber } from '@/lib/format';
import { toast } from '@/lib/toast';
import { useBookSourceRuns } from './use-book-source-data';
import { runStatusLabel, type BookSourceRun } from './types';

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function ExportRunButton({ runId }: { runId: string }) {
  const [exporting, setExporting] = useState(false);
  const runExport = async () => {
    setExporting(true);
    try {
      const file = await api.exportCheckRun(runId);
      saveBlob(file.blob, file.filename);
    } catch (err) {
      toast.error('导出失败', errorMessage(err));
    } finally {
      setExporting(false);
    }
  };
  return (
    <Button variant="ghost" size="sm" loading={exporting} onClick={() => void runExport()}>
      导出
    </Button>
  );
}

function historyTable(runs: BookSourceRun[]) {
  return (
    <div className="overflow-auto rounded-sm border border-border-soft">
      <table className="w-full min-w-[620px] text-meta">
        <thead className="bg-surface-sunken text-left text-muted">
          <tr>
            <th className="px-2 py-1.5 font-medium">开始</th>
            <th className="px-2 py-1.5 font-medium">状态</th>
            <th className="px-2 py-1.5 font-medium">范围</th>
            <th className="px-2 py-1.5 font-medium">进度</th>
            <th className="px-2 py-1.5 font-medium">通过/疑似</th>
            <th className="px-2 py-1.5 font-medium">触发</th>
            <th className="px-2 py-1.5 font-medium">CSV</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr key={run.runId} className="border-t border-border-soft">
              <td className="px-2 py-1.5 text-text-soft">{formatDateTime(run.startedAt)}</td>
              <td className="px-2 py-1.5 text-text-soft">
                {run.statusLabel || runStatusLabel(run)}
              </td>
              <td className="max-w-[220px] truncate px-2 py-1.5 text-muted">
                {run.scopeMode === 'selected'
                  ? (run.scopeNames || []).join('、') || '选中合集'
                  : '全部合集'}
              </td>
              <td className="px-2 py-1.5 font-mono text-text-soft">
                {formatNumber(run.checked ?? 0)}/{formatNumber(run.total ?? 0)}
              </td>
              <td className="px-2 py-1.5 font-mono">
                <span className="text-success">{formatNumber(run.passed ?? 0)}</span>
                <span className="text-dim"> / </span>
                <span className="text-warn">{formatNumber(run.suspect ?? 0)}</span>
              </td>
              <td className="px-2 py-1.5 text-muted">{run.trigger || '—'}</td>
              <td className="px-2 py-1.5">
                <ExportRunButton runId={run.runId} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function BookSourceHistoryDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [page, setPage] = useState(1);
  useEffect(() => {
    if (!open) setPage(1);
  }, [open]);
  const runs = useBookSourceRuns(open, page);
  const data = runs.data;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" className="max-w-[1080px]" data-testid="dialog-book-source-history">
        <DialogHeader>
          <DialogTitle>书源体检历史</DialogTitle>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          {runs.isPending ? <LoadingState variant="table" rows={6} /> : null}
          {runs.isError ? (
            <ErrorState error={runs.error} compact onRetry={() => void runs.refetch()} />
          ) : null}
          {data?.items.length ? (
            <>
              {historyTable(data.items)}
              <ListPagination
                total={data.pagination.total}
                page={data.pagination.page}
                pageSize={data.pagination.pageSize}
                pageCount={data.pagination.totalPages}
                unit="条"
                onPageChange={setPage}
              />
            </>
          ) : null}
          {data && !data.items.length ? <EmptyState compact title="暂无体检历史" /> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
