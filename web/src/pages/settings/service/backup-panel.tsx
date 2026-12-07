import * as React from 'react';
import { Download } from 'lucide-react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { SectionPanel } from '@/components/common/section-panel';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function BackupPanel() {
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const download = async () => {
    setBusy(true);
    setError('');
    try {
      const file = await api.backupExport();
      saveBlob(file.blob, file.filename);
      setOpen(false);
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SectionPanel title="数据备份" meta="数据库 + 密钥 + 校验清单">
      <div className="flex flex-col gap-3">
        <p className="text-meta text-muted">
          下载 tar.gz 离线保存，包含 subdeck.db、secret.key、manifest.json 与 SHA256SUMS。恢复时
          需先停止服务，再按「数据、备份与恢复」文档操作；丢失 secret.key
          将无法解密已保存的密钥与配置。
        </p>
        <div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="backup-download"
            onClick={() => setOpen(true)}
          >
            <Download aria-hidden className="size-4" />
            下载备份
          </Button>
        </div>
      </div>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="下载数据备份"
        description="备份包含管理员密码哈希与 secret.key，请只保存在可信位置，不要通过聊天或公开链接分享。"
        confirmLabel="下载备份"
        cancelLabel="取消"
        loading={busy}
        error={error}
        requireCheckbox="我已了解备份包含密钥，会妥善保管"
        onConfirm={() => void download()}
      />
    </SectionPanel>
  );
}
