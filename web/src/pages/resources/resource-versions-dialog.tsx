import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { ResourceVersionMeta } from '@/lib/contracts/generated';
import {
  useRestoreVersion,
  useVersionQueries,
  useVersionSelection,
} from './editor/version-history/use-version-history';
import { DiffPanel } from './editor/version-history/version-diff-panel';
import { VersionList } from './editor/version-history/version-list';

export function ResourceVersionsDialog({
  open,
  onOpenChange,
  resourceId,
  onRestored,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  resourceId: number;
  onRestored?: () => void;
}) {
  const selection = useVersionSelection(open, resourceId);
  const queries = useVersionQueries(resourceId, open, selection, Boolean(selection.restoreTarget));
  const restore = useRestoreVersion(
    resourceId,
    queries.current.data?.data.revision,
    selection.restoreTarget,
    selection.setRestoreTarget,
    onRestored,
    queries.versions.refetch,
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="full" className="max-w-[1080px]" data-testid="dialog-version-history">
        <DialogHeader>
          <DialogTitle>历史版本</DialogTitle>
          <DialogDescription>
            选择两个版本查看差异；恢复会生成新版本，元信息不会被恢复。
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="grid min-h-0 grid-cols-1 gap-3 overflow-hidden lg:grid-cols-[320px_minmax(0,1fr)]">
          <VersionList
            query={queries.versions}
            page={selection.page}
            selection={selection.selection}
            onSelect={selection.selectVersion}
            onPage={selection.setPage}
            onRestore={restore.setRestoreTarget}
          />
          <DiffPanel diff={queries.diff} from={selection.from} to={selection.to} />
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
        <RestoreConfirm target={selection.restoreTarget} restore={restore} />
      </DialogContent>
    </Dialog>
  );
}

function RestoreConfirm({
  target,
  restore,
}: {
  target: ResourceVersionMeta | null;
  restore: ReturnType<typeof useRestoreVersion>;
}) {
  return (
    <ConfirmDialog
      open={Boolean(target)}
      onOpenChange={(next) => {
        if (!next) {
          restore.setRestoreTarget(null);
          restore.setRestoreError(null);
        }
      }}
      title={`恢复到版本 v${target?.versionNo ?? ''}？`}
      description={
        <span className="flex flex-col gap-1.5 text-left">
          <span>恢复会生成一个新的当前版本，以下内容不会恢复：</span>
          <span>· 名称、slug、类型、来源地址等元信息</span>
          <span>· AI Key、书源请求头等敏感字段</span>
          <span>· 当前未保存的编辑内容会丢失</span>
          <span>· 恢复后的内容可能随后被来源同步覆盖</span>
        </span>
      }
      tone="danger"
      confirmLabel="确认恢复"
      loading={restore.restoring}
      error={restore.restoreError}
      requireCheckbox="我已确认恢复影响，并理解无法恢复元信息与敏感字段"
      onConfirm={() => void restore.restore()}
    />
  );
}
