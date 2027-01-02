import { AlertTriangle, FileWarning } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { OneTimeSecret } from '@/components/common/one-time-secret';

export function OneTimeTokenBanner({
  token,
  onDismiss,
}: {
  token: { value: string; label: string } | null;
  onDismiss: () => void;
}) {
  if (!token) return null;
  return (
    <div className="mb-3">
      <OneTimeSecret
        title={token.label}
        items={[{ label: token.label, value: token.value }]}
        description="保存成功后仅显示一次；关闭后无法再次查看。"
        onClose={onDismiss}
      />
    </div>
  );
}

export function DraftBanner({
  savedAt,
  onRestore,
  onDiscard,
}: {
  savedAt: number;
  onRestore: () => void;
  onDiscard: () => void;
}) {
  return (
    <div
      data-testid="editor-draft-banner"
      className="mb-3 flex flex-wrap items-center gap-2 rounded-sm border border-info/40 bg-info-soft px-3 py-2 text-body text-text-soft"
    >
      <FileWarning aria-hidden className="size-4 text-info" />
      <span className="min-w-0 flex-1">
        发现本次会话的未保存草稿（{new Date(savedAt).toLocaleTimeString('zh-CN')}
        ），刷新页面后会丢失。
      </span>
      <Button variant="secondary" size="sm" onClick={onRestore}>
        恢复草稿
      </Button>
      <Button variant="ghost" size="sm" onClick={onDiscard}>
        丢弃
      </Button>
    </div>
  );
}

export function EditorMessages({
  error,
  warnings,
  validationMessage,
  onClear,
}: {
  error?: string | null;
  warnings?: string[];
  validationMessage?: string | null;
  onClear?: () => void;
}) {
  if (!error && !warnings?.length && !validationMessage) return null;
  return (
    <div className="mb-2 flex flex-col gap-1.5">
      {error ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-body text-danger"
        >
          <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 flex-1">{error}</span>
          {onClear ? (
            <Button variant="ghost" size="sm" onClick={onClear}>
              关闭
            </Button>
          ) : null}
        </div>
      ) : null}
      {validationMessage ? (
        <div className="rounded-sm border border-warn/50 bg-warn-soft px-3 py-2 text-meta text-warn">
          {validationMessage}
        </div>
      ) : null}
      {warnings?.map((warning, index) => (
        <div
          key={`${warning}-${index}`}
          className="rounded-sm border border-warn/50 bg-warn-soft px-3 py-2 text-meta text-warn"
        >
          {warning}
        </div>
      ))}
    </div>
  );
}
