import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { ResourceView } from '@/lib/contracts/generated';
import { formatNumber } from '@/lib/format';
import { useBookSourceStart } from './use-book-source-start';
import type { BookSourceScope } from './use-book-source-panel';
import type { BookSourceRateLimit } from './types';
import { rateLimitLabel } from './types';

function startDialogFooter({
  busy,
  blocked,
  onClose,
  onSubmit,
}: {
  busy: boolean;
  blocked: boolean;
  onClose: () => void;
  onSubmit: () => void;
}) {
  return (
    <DialogFooter>
      <Button variant="secondary" onClick={onClose} disabled={busy}>
        取消
      </Button>
      <Button variant="primary" loading={busy} disabled={blocked} onClick={onSubmit}>
        开始体检
      </Button>
    </DialogFooter>
  );
}

export function BookSourceStartDialog({
  open,
  onOpenChange,
  resource,
  onStart,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  resource: ResourceView;
  onStart: (scope: BookSourceScope) => Promise<boolean>;
}) {
  const form = useBookSourceStart(open, resource, onStart, () => onOpenChange(false));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" className="max-w-[640px]" data-testid="dialog-book-source-start">
        <DialogHeader>
          <DialogTitle>开始书源体检</DialogTitle>
          <DialogDescription>
            体检会请求书源站点；同一时间只允许一个批次，且有手动限速。
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <StartScopePicker mode={form.mode} onMode={form.setMode} resourceName={resource.name} />
          {form.estimate.isPending ? <LoadingState variant="line" /> : null}
          {form.estimate.isError ? (
            <ErrorState
              error={form.estimate.error}
              compact
              onRetry={() => void form.estimate.refetch()}
            />
          ) : null}
          {form.data ? (
            <EstimateSummary
              data={form.data}
              blockedMessage={form.blocked ? blockReason(form.data) : null}
            />
          ) : null}
          {form.error ? (
            <p
              role="alert"
              className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-meta text-danger"
            >
              {form.error}
            </p>
          ) : null}
        </DialogBody>
        {startDialogFooter({
          busy: form.busy,
          blocked: form.blocked,
          onClose: () => onOpenChange(false),
          onSubmit: () => void form.submit(),
        })}
      </DialogContent>
    </Dialog>
  );
}

function StartScopePicker({
  mode,
  onMode,
  resourceName,
}: {
  mode: BookSourceScope['mode'];
  onMode: (mode: BookSourceScope['mode']) => void;
  resourceName: string;
}) {
  return (
    <div>
      <div className="mb-1 text-label font-medium text-text-soft">范围</div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant={mode === 'all' ? 'primary' : 'secondary'}
          size="sm"
          aria-pressed={mode === 'all'}
          onClick={() => onMode('all')}
        >
          全部书源合集
        </Button>
        <Button
          variant={mode === 'selected' ? 'primary' : 'secondary'}
          size="sm"
          aria-pressed={mode === 'selected'}
          onClick={() => onMode('selected')}
        >
          仅当前合集（{resourceName}）
        </Button>
      </div>
    </div>
  );
}

function blockReason(data: NonNullable<ReturnType<typeof useBookSourceStart>['data']>): string {
  if (data.activeRun) return '已有体检批次在运行，请等待完成或先取消。';
  if (!data.total) return '所选范围没有可体检的书源。';
  if (data.rateLimit?.limited) return rateLimitLabel(data.rateLimit);
  return '';
}

function EstimateSummary({
  data,
  blockedMessage,
}: {
  data: NonNullable<ReturnType<typeof useBookSourceStart>['data']>;
  blockedMessage: string | null;
}) {
  const rateLimit: BookSourceRateLimit | undefined = data.rateLimit;
  return (
    <div className="rounded-sm border border-border-soft bg-surface-sunken p-3 text-meta">
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <span className="text-text-soft">
          可体检 <strong className="font-mono text-text">{formatNumber(data.total)}</strong>
        </span>
        <span className="text-muted">单批上限 {formatNumber(data.limitedTo)}</span>
        {data.remaining ? (
          <span className="text-warn">超出 {formatNumber(data.remaining)}</span>
        ) : null}
        {data.disabledSources ? (
          <span className="text-muted">停用 {formatNumber(data.disabledSources)}</span>
        ) : null}
        {data.parseErrorCount ? (
          <span className="text-warn">解析失败合集 {formatNumber(data.parseErrorCount)}</span>
        ) : null}
      </div>
      <p className={rateLimit?.limited ? 'mt-1 text-warn' : 'mt-1 text-muted'}>
        {rateLimitLabel(rateLimit)}
      </p>
      {data.collections?.length ? (
        <p className="mt-1 truncate text-dim">
          合集：{data.collections.map((item) => item.name || `#${item.id}`).join('、')}
        </p>
      ) : null}
      {blockedMessage ? (
        <p className="mt-1 flex items-center gap-1 text-warn">
          <AlertTriangle aria-hidden className="size-3.5" />
          {blockedMessage}
        </p>
      ) : null}
    </div>
  );
}
