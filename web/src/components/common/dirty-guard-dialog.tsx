import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export function DirtyGuardDialog({
  open,
  onStay,
  onDiscard,
}: {
  open: boolean;
  onStay: () => void;
  onDiscard: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onStay() : undefined)}>
      <DialogContent size="sm" hideClose>
        <DialogHeader>
          <DialogTitle>有未保存的修改</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <p className="text-body text-muted">离开后当前修改会丢失，且无法恢复。</p>
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" autoFocus onClick={onStay}>
            继续编辑
          </Button>
          <Button variant="danger" onClick={onDiscard}>
            放弃修改
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
