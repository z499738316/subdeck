import { useQuery } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { formatDateTime } from '@/lib/format';
import { LoadingState } from '@/components/common/loading-state';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { StatusLamp } from '@/components/common/status-lamp';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  familyElapsedText,
  familyErrorText,
  familyStatusInfo,
  normalizeFamilyChecks,
  type FamilyServiceRow,
} from './services-model';

export function FamilyHistoryDialog({
  open,
  onOpenChange,
  service,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  service: FamilyServiceRow | null;
}) {
  const query = useQuery({
    queryKey: queryKeys.familyChecks(service?.id ?? 0),
    queryFn: () => api.familyChecks(service?.id ?? 0, 100),
    enabled: open && Boolean(service),
  });
  const items = normalizeFamilyChecks(query.data);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" data-testid="dialog-family-history" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>检查历史</DialogTitle>
          <DialogDescription>
            「{service?.name || ''}」最近 100 条 / 30 天记录；服务删除后历史一并清除。
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <HistoryPanel
            items={items}
            loading={query.isPending}
            error={query.isError ? query.error : null}
            onRetry={() => void query.refetch()}
          />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

function HistoryTable({ items }: { items: ReturnType<typeof normalizeFamilyChecks> }) {
  return (
    <div className="overflow-hidden rounded-sm border border-border-soft">
      <table className="w-full text-left text-meta">
        <thead className="bg-surface-sunken text-muted">
          <tr>
            <th className="px-2 py-2 font-medium">状态</th>
            <th className="px-2 py-2 font-medium">时间</th>
            <th className="px-2 py-2 font-medium">HTTP</th>
            <th className="px-2 py-2 font-medium">耗时</th>
            <th className="px-2 py-2 font-medium">错误</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, index) => {
            const info = familyStatusInfo(item.status);
            return (
              <tr key={`${item.checkedAt}-${index}`} className="border-t border-border-soft">
                <td className="px-2 py-2">
                  <StatusLamp status={info.lamp} label={info.label} />
                </td>
                <td className="px-2 py-2 font-mono text-text-soft">
                  {formatDateTime(item.checkedAt)}
                </td>
                <td className="px-2 py-2 font-mono text-muted">{item.httpStatus || '—'}</td>
                <td className="px-2 py-2 font-mono text-muted">
                  {familyElapsedText(item.elapsedMs)}
                </td>
                <td className="px-2 py-2">
                  {item.errorCode ? (
                    <Badge tone="danger">{familyErrorText(item.errorCode)}</Badge>
                  ) : (
                    <span className="text-dim">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function HistoryPanel({
  items,
  loading,
  error,
  onRetry,
}: {
  items: ReturnType<typeof normalizeFamilyChecks>;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
}) {
  if (loading) {
    return (
      <div data-testid="state-loading">
        <LoadingState variant="table" rows={4} />
      </div>
    );
  }
  if (error) {
    return (
      <div data-testid="state-error">
        <ErrorState compact error={error} onRetry={onRetry} />
      </div>
    );
  }
  if (!items.length) {
    return (
      <div data-testid="state-empty">
        <EmptyState
          compact
          icon={<History aria-hidden className="size-5" />}
          title="还没有检查记录"
          description="手动检查或等待下一次定时探测后，这里会出现结果。"
        />
      </div>
    );
  }
  return <HistoryTable items={items} />;
}
