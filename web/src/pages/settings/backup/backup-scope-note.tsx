export const BACKUP_SCOPE_LINE_1 =
  '包内包含 subdeck.db、secret.key、manifest.json 与 SHA256SUMS；不含 substore/ 与 victoriametrics/。';
export const BACKUP_SCOPE_LINE_2 =
  '完整冷备与恢复步骤见部署文档「数据、备份与恢复」；恢复前先停止服务。';

export function BackupScopeNote() {
  return (
    <div data-testid="backup-scope-note" className="flex flex-col gap-1">
      <p className="break-words text-meta text-muted">{BACKUP_SCOPE_LINE_1}</p>
      <p className="break-words text-meta text-muted">{BACKUP_SCOPE_LINE_2}</p>
    </div>
  );
}
