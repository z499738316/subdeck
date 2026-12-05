import type { HostItem } from '../monitor-types';
import { HostAccessDialog } from './host-access-dialog';
import { HostCopyFallbackDialog } from './host-copy-fallback-dialog';
import { HostCopyShortErrorDialog } from './host-copy-short-error-dialog';
import { HostDeleteDialog } from './host-delete-dialog';
import { HostFormDialog } from './host-form-dialog';
import { HostHttpConfirmDialog } from './host-http-confirm-dialog';
import { HostRotateDialog } from './host-rotate-dialog';
import type { useHostCopyActions } from './use-host-copy-actions';
import type {
  useHostsAccess,
  useHostsDelete,
  useHostsForm,
  useHostsRotate,
} from './use-hosts-actions';

type FormController = ReturnType<typeof useHostsForm>;
type AccessController = ReturnType<typeof useHostsAccess>;
type RotateController = ReturnType<typeof useHostsRotate>;
type DeleteController = ReturnType<typeof useHostsDelete>;
type CopyController = ReturnType<typeof useHostCopyActions>;

export function HostsFormLayer({
  form,
  access,
  hosts,
  latestVersion,
  onCloseAccess,
  onRotate,
  onHostChanged,
}: {
  form: FormController;
  access: AccessController;
  hosts: HostItem[];
  latestVersion: string;
  onCloseAccess: () => void;
  onRotate: (host: HostItem) => void;
  /** 主机变更（自动升级切换成功）：回写缓存并刷新列表。 */
  onHostChanged: (host: HostItem) => void;
}) {
  // 对话框打开期间列表轮询更新时，按 id 取最新主机，升级后提示随下一次上报消失。
  const accessHost = access.target
    ? (hosts.find((host) => host.id === access.target?.id) ?? access.target)
    : null;
  return (
    <>
      <HostFormDialog
        open={form.open}
        host={form.editing}
        hosts={hosts}
        onOpenChange={(open) => {
          if (!open) form.close();
        }}
        onSubmit={form.submit}
      />
      <HostAccessDialog
        host={accessHost}
        latestVersion={latestVersion}
        open={access.open}
        onOpenChange={access.setOpen}
        onClose={onCloseAccess}
        onRotate={onRotate}
        onAutoUpdateChange={onHostChanged}
      />
    </>
  );
}

function HostsCopyDialogs({ copy }: { copy: CopyController }) {
  return (
    <>
      <HostCopyShortErrorDialog
        failure={copy.shortError}
        retrying={copy.shortRetrying}
        onOpenChange={(open) => {
          if (!open) copy.dismissShortError();
        }}
        onRetry={copy.retryShortCopy}
        onCopyFull={copy.copyFullFromShortError}
      />
      <HostCopyFallbackDialog
        open={Boolean(copy.shortManual)}
        value={copy.shortManual?.value ?? ''}
        retrying={copy.shortManualRetrying}
        source="short"
        onOpenChange={(open) => {
          if (!open) copy.closeShortManual();
        }}
        onRetry={copy.retryShortManual}
      />
      <HostCopyFallbackDialog
        open={Boolean(copy.fullManual)}
        value={copy.fullManual?.value ?? ''}
        retrying={copy.fullCopying}
        onOpenChange={(open) => {
          if (!open) copy.closeFullManual();
        }}
        onRetry={copy.retryFullManual}
      />
      <HostHttpConfirmDialog
        open={Boolean(copy.confirmHost)}
        title="复制完整命令"
        description="继续会以明文传输安装命令与主机凭据，建议改用 HTTPS。"
        onOpenChange={(open) => {
          if (!open) copy.cancelConfirm();
        }}
        onConfirm={copy.confirmFullCopy}
      />
    </>
  );
}

export function HostsActionLayer({
  rotate,
  remove,
  copy,
}: {
  rotate: RotateController;
  remove: DeleteController;
  copy: CopyController;
}) {
  return (
    <>
      <HostRotateDialog
        host={rotate.target}
        open={rotate.open}
        loading={rotate.loading}
        error={rotate.error}
        onOpenChange={(open) => {
          if (!open) rotate.close();
        }}
        onConfirm={() => void rotate.confirm()}
      />
      <HostDeleteDialog
        host={remove.target}
        open={remove.open}
        loading={remove.loading}
        error={remove.error}
        onOpenChange={(open) => {
          if (!open) remove.close();
        }}
        onConfirm={(name) => void remove.confirm(name)}
      />
      <HostsCopyDialogs copy={copy} />
    </>
  );
}
