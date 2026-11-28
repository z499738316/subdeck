import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { BOOK_SOURCE_INTERVALS, useBookSourceSettings } from './use-book-source-settings';

export function BookSourceSettingsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const settings = useBookSourceSettings(open, () => onOpenChange(false));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" className="max-w-[840px]" data-testid="dialog-book-source-settings">
        <DialogHeader>
          <DialogTitle>书源体检设置</DialogTitle>
          <DialogDescription>自动体检按间隔执行；手动体检另有限速。</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <BookSourceSettingsForm settings={settings} />
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={settings.busy}>
            取消
          </Button>
          <Button
            variant="primary"
            loading={settings.busy}
            disabled={!settings.query.data}
            onClick={() => void settings.save()}
          >
            保存设置
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BookSourceSettingsForm({
  settings,
}: {
  settings: ReturnType<typeof useBookSourceSettings>;
}) {
  const query = settings.query;
  return (
    <>
      {query.isPending ? <LoadingState variant="form" rows={2} /> : null}
      {query.isError ? (
        <ErrorState error={query.error} compact onRetry={() => void query.refetch()} />
      ) : null}
      {query.data ? (
        <>
          <div className="flex items-center justify-between gap-3 rounded-sm border border-border-soft bg-surface p-3">
            <div>
              <div className="text-label font-medium text-text">自动体检</div>
              <p className="text-meta text-muted">按间隔自动检查全部书源合集。</p>
            </div>
            <Switch
              checked={settings.enabled}
              onCheckedChange={settings.setEnabled}
              aria-label="自动体检"
            />
          </div>
          <div>
            <div className="mb-1 text-label font-medium text-text-soft">间隔</div>
            <div className="flex flex-wrap gap-2">
              {BOOK_SOURCE_INTERVALS.map((value) => (
                <Button
                  key={value}
                  size="sm"
                  variant={settings.hours === value ? 'primary' : 'secondary'}
                  aria-pressed={settings.hours === value}
                  onClick={() => settings.setHours(value)}
                >
                  每 {value} 小时
                </Button>
              ))}
            </div>
          </div>
          {settings.error ? (
            <p
              role="alert"
              className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-meta text-danger"
            >
              {settings.error}
            </p>
          ) : null}
        </>
      ) : null}
    </>
  );
}
