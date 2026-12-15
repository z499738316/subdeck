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
import { BackupScopeNote } from './backup-scope-note';

const DECRYPT_COMMAND =
  'node dist/scripts/backup-decrypt.js <绝对路径/备份包.tar.gz.enc> <绝对路径/新建空目录>';
const RESTORE_COMMAND =
  'node dist/scripts/db-restore.js --backup <绝对路径/备份目录> --data-dir <绝对路径/DATA_DIR> --force';

const STEPS: Array<{ text: string; command?: string }> = [
  { text: '停止服务，取回备份包。' },
  {
    text: '加密包用离线解密 CLI 输出到新建空目录（未加密包先解压 tar.gz 到新建空目录）；口令从 BACKUP_PASSPHRASE 环境变量或终端输入读取，不接受命令行参数，换过口令的旧包用对应旧口令。',
    command: DECRYPT_COMMAND,
  },
  { text: '校验 SHA256SUMS 与数据库完整性。' },
  {
    text: '用当前恢复命令恢复到数据目录；--backup 与 --data-dir 都用绝对路径，数据目录非空需加 --force：',
    command: RESTORE_COMMAND,
  },
  { text: '启动服务，检查公开链接、密钥与监控。' },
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
          <ol className="list-decimal space-y-3 pl-5 text-body text-text-soft">
            {STEPS.map((step) => (
              <li key={step.text}>
                <span>{step.text}</span>
                {step.command ? (
                  <pre className="mt-2 whitespace-pre-wrap break-all rounded-sm border border-border-soft bg-surface-sunken px-3 py-2 font-mono text-code text-text-soft">
                    <code>{step.command}</code>
                  </pre>
                ) : null}
              </li>
            ))}
          </ol>
          <BackupScopeNote />
          <div className="flex flex-col gap-1">
            <h3 className="text-label font-medium text-text">完整冷备</h3>
            <p className="text-meta text-muted">
              停止服务后复制整个数据目录（含 victoriametrics/）与 substore-data（含
              substore/）；恢复时放回原目录再启动。
            </p>
          </div>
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
