import { useEffect, useRef, type RefObject } from 'react';
import { AlertTriangle } from 'lucide-react';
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
import { formatDateTime } from '@/lib/format';
import {
  CONFLICT_LOADING_MESSAGE,
  CONFLICT_LOAD_ERROR_PREFIX,
  CONFLICT_SAVE_ERROR_PREFIX,
  CONFLICT_SERVER_DELETED_MESSAGE,
  CONFLICT_WARNING_MESSAGE,
  reconflictedMessage,
  serverResourceSummary,
} from './save-conflict-model';

export interface SaveConflictDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  localRevision: number;
  serverResource: ResourceView | null;
  serverLoading: boolean;
  serverError: string | null;
  serverDeleted: boolean;
  reconflictedFrom: number | null;
  reloading: boolean;
  saveError: string | null;
  saving: boolean;
  onReload: () => void;
  onOverwrite: () => void;
  onRetryServer: () => void;
}

function ConflictSummary({
  localRevision,
  serverResource,
  serverLoading,
}: {
  localRevision: number;
  serverResource: ResourceView | null;
  serverLoading: boolean;
}) {
  const summary = serverResourceSummary(serverResource);
  const serverRevision = serverLoading ? '—' : (summary.revision ?? '—');
  const serverName = summary.name ?? '—';
  const serverUpdatedAt = summary.updatedAt ? formatDateTime(summary.updatedAt) : '—';
  return (
    <div
      data-testid="conflict-server-summary"
      className="rounded-sm border border-border-soft bg-surface-sunken px-3 py-2"
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
        <dt className="text-meta text-muted">{'本地草稿基于修订号 '}</dt>
        <dd
          data-testid="conflict-local-revision"
          className="min-w-0 break-words font-mono text-text"
        >
          {localRevision}
        </dd>
        <dt className="text-meta text-muted">{'服务端当前修订号 '}</dt>
        <dd
          data-testid="conflict-server-revision"
          className="min-w-0 break-words font-mono text-text"
        >
          {serverRevision}
        </dd>
        <dt className="text-meta text-muted">{'服务端名称 '}</dt>
        <dd
          data-testid="conflict-server-name"
          className="min-w-0 break-words text-text"
          title={serverResource?.name ?? undefined}
        >
          {serverName}
        </dd>
        <dt className="text-meta text-muted">{'服务端更新时间 '}</dt>
        <dd data-testid="conflict-server-updated-at" className="min-w-0 break-words text-text">
          {serverUpdatedAt}
        </dd>
        {summary.revision !== null && !serverLoading ? (
          <>
            <dt className="text-meta text-muted">{'服务端状态 '}</dt>
            <dd data-testid="conflict-server-enabled" className="min-w-0 break-words text-text">
              {summary.enabled ? '启用' : '停用'}
            </dd>
          </>
        ) : null}
      </dl>
    </div>
  );
}

function ConflictAlerts({
  serverError,
  serverDeleted,
  saveError,
  saving,
  onRetryServer,
}: {
  serverError: string | null;
  serverDeleted: boolean;
  saveError: string | null;
  saving: boolean;
  onRetryServer: () => void;
}) {
  return (
    <>
      {serverDeleted ? (
        <p
          role="alert"
          className="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
        >
          {CONFLICT_SERVER_DELETED_MESSAGE}
        </p>
      ) : null}
      {!serverDeleted && serverError ? (
        <div className="flex flex-wrap items-start gap-2">
          <p
            role="alert"
            className="min-w-0 flex-1 rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
          >
            {CONFLICT_LOAD_ERROR_PREFIX}
            {serverError}
          </p>
          <Button variant="secondary" size="sm" onClick={onRetryServer} disabled={saving}>
            重试
          </Button>
        </div>
      ) : null}
      {saveError ? (
        <p
          role="alert"
          className="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
        >
          {CONFLICT_SAVE_ERROR_PREFIX}
          {saveError}
        </p>
      ) : null}
    </>
  );
}

function ConflictWarning() {
  return (
    <div className="flex items-start gap-2 rounded-sm border border-warn/50 bg-warn-soft px-3 py-2 text-meta text-warn">
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      <p className="min-w-0 break-words">{CONFLICT_WARNING_MESSAGE}</p>
    </div>
  );
}

function ConflictDialogBody(props: {
  localRevision: number;
  serverResource: ResourceView | null;
  serverLoading: boolean;
  statusText: string | null;
  reconflicted: string | null;
  alertRef: RefObject<HTMLParagraphElement | null>;
  serverError: string | null;
  serverDeleted: boolean;
  saveError: string | null;
  saving: boolean;
  onRetryServer: () => void;
}) {
  return (
    <DialogBody className="flex flex-col gap-3 text-body text-text-soft">
      {props.statusText ? (
        <p role="status" aria-live="polite" className="text-meta text-muted">
          {props.statusText}
        </p>
      ) : null}
      <ConflictSummary
        localRevision={props.localRevision}
        serverResource={props.serverResource}
        serverLoading={props.serverLoading}
      />
      <ConflictWarning />
      {props.reconflicted ? (
        <p
          ref={props.alertRef}
          role="alert"
          tabIndex={-1}
          className="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
        >
          {props.reconflicted}
        </p>
      ) : null}
      <ConflictAlerts
        serverError={props.serverError}
        serverDeleted={props.serverDeleted}
        saveError={props.saveError}
        saving={props.saving}
        onRetryServer={props.onRetryServer}
      />
    </DialogBody>
  );
}

function ConflictDialogFooter(props: {
  saving: boolean;
  serverMissing: boolean;
  reloading: boolean;
  onCancel: () => void;
  onReload: () => void;
  onOverwrite: () => void;
}) {
  return (
    <DialogFooter
      data-testid="conflict-dialog-footer"
      className="flex-col sm:flex-row sm:justify-end max-md:flex-col max-md:items-stretch"
    >
      <Button
        variant="ghost"
        className="max-md:min-h-11 max-md:w-full"
        onClick={props.onCancel}
        disabled={props.saving}
      >
        取消
      </Button>
      <Button
        variant="secondary"
        className="max-md:min-h-11 max-md:w-full"
        onClick={props.onReload}
        disabled={props.saving || props.serverMissing}
        loading={props.reloading}
      >
        重新加载
      </Button>
      <Button
        variant="danger"
        className="max-md:min-h-11 max-md:w-full"
        onClick={props.onOverwrite}
        disabled={props.saving || props.serverMissing}
        loading={props.saving}
        loadingLabel="覆盖保存中"
      >
        覆盖保存
      </Button>
    </DialogFooter>
  );
}

export function SaveConflictDialog(props: SaveConflictDialogProps) {
  const { open, onOpenChange, saving, serverLoading, serverResource, reloading } = props;
  const alertRef = useRef<HTMLParagraphElement | null>(null);
  const reconflicted =
    props.reconflictedFrom !== null && serverResource && !serverLoading
      ? reconflictedMessage(props.reconflictedFrom, serverResource.revision)
      : null;
  useEffect(() => {
    if (!reconflicted) return;
    alertRef.current?.focus();
    const timer = setTimeout(() => alertRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [reconflicted]);

  const handleOpenChange = (next: boolean) => {
    if (!next && saving) return;
    onOpenChange(next);
  };
  const serverMissing =
    !serverResource ||
    serverLoading ||
    reloading ||
    props.serverDeleted ||
    Boolean(props.serverError);
  const statusText = saving ? '正在覆盖保存…' : serverLoading ? CONFLICT_LOADING_MESSAGE : null;
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent size="md" data-testid="editor-conflict" hideClose={saving}>
        <DialogHeader>
          <DialogTitle>资源在其他地方被修改</DialogTitle>
          <DialogDescription>继续保存会覆盖服务端的新版本，请选择处理方式。</DialogDescription>
        </DialogHeader>
        <ConflictDialogBody
          localRevision={props.localRevision}
          serverResource={serverResource}
          serverLoading={serverLoading}
          statusText={statusText}
          reconflicted={reconflicted}
          alertRef={alertRef}
          serverError={props.serverError}
          serverDeleted={props.serverDeleted}
          saveError={props.saveError}
          saving={saving}
          onRetryServer={props.onRetryServer}
        />
        <ConflictDialogFooter
          saving={saving}
          serverMissing={serverMissing}
          reloading={reloading}
          onCancel={() => handleOpenChange(false)}
          onReload={props.onReload}
          onOverwrite={props.onOverwrite}
        />
      </DialogContent>
    </Dialog>
  );
}
