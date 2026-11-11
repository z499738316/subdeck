import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatDateTime, formatNumber } from '@/lib/format';
import { useBookSourceRuns } from './use-book-source-data';
import { runStatusLabel } from './types';

export function BookSourceHistoryDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const runs = useBookSourceRuns(open);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" data-testid="dialog-book-source-history">
        <DialogHeader>
          <DialogTitle>书源体检历史</DialogTitle>
        </DialogHeader>
        <DialogBody>
          {runs.isPending ? <LoadingState variant="table" rows={6} /> : null}
          {runs.isError ? (
            <ErrorState error={runs.error} compact onRetry={() => void runs.refetch()} />
          ) : null}
          {runs.data?.length ? (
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
                  </tr>
                </thead>
                <tbody>
                  {runs.data.map((run) => (
                    <tr key={run.runId} className="border-t border-border-soft">
                      <td className="px-2 py-1.5 text-text-soft">
                        {formatDateTime(run.startedAt)}
                      </td>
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
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {runs.data && !runs.data.length ? <EmptyState compact title="暂无体检历史" /> : null}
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
