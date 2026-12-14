import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

const STEPS = [
  '停止服务，取回备份包。',
  '加密包：用离线解密 CLI 输出到新建空目录；口令从 BACKUP_PASSPHRASE 或交互输入读取，不接受命令行参数；换过口令的旧包需用对应旧口令。',
  '校验 SHA256SUMS 与数据库完整性。',
  '用 scripts/db-restore.mjs 恢复到数据目录。',
  '启动服务，检查公开链接、密钥与监控。',
];

export function BackupRestoreDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" data-testid="dialog-backup-restore">
        <DialogHeader>
          <DialogTitle>恢复说明</DialogTitle>
          <DialogDescription>管理端不提供恢复或解密下载。</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          <ol className="list-decimal space-y-2 pl-5 text-body text-text-soft">
            {STEPS.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p className="text-meta text-muted">
            包内只有 subdeck.db、secret.key、manifest.json 与 SHA256SUMS；不含 substore/ 与
            victoriametrics/；完整冷备仍按部署流程执行。
          </p>
        </DialogBody>
        <DialogFooter>
          <Button
            variant="secondary"
            size="md"
            data-testid="action-backup-restore-close"
            onClick={() => onOpenChange(false)}
          >
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
