import { Button } from '@/components/ui/button';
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

export function SaveConflictDialog({
  open,
  onOpenChange,
  serverResource,
  localRevision,
  saving,
  onReload,
  onOverwrite,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  serverResource: ResourceView | null;
  localRevision: number;
  saving: boolean;
  onReload: () => void;
  onOverwrite: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" data-testid="editor-conflict">
        <DialogHeader>
          <DialogTitle>资源已在其他地方被修改</DialogTitle>
          <DialogDescription>继续保存会覆盖服务端的新版本，请选择处理方式。</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-2 text-body text-text-soft">
          <p>
            你基于修订号 <span className="font-mono text-text">{localRevision}</span> 编辑；
            服务端当前修订号为{' '}
            <span className="font-mono text-text">{serverResource?.revision ?? '未知'}</span>。
          </p>
          <div className="rounded-sm border border-warn/50 bg-warn-soft px-3 py-2 text-meta text-warn">
            覆盖保存会丢弃服务端的新修改；重新加载会丢弃你当前的未保存修改。
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>
            取消
          </Button>
          <Button variant="secondary" onClick={onReload} disabled={saving}>
            重新加载
          </Button>
          {serverResource ? (
            <Button variant="danger" onClick={onOverwrite} loading={saving}>
              覆盖保存
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
