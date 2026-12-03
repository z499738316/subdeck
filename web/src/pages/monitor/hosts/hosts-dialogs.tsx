import type { HostItem } from '@/lib/api-types';
import { HostAccessDialog } from './host-access-dialog';
import { HostCopyFallbackDialog } from './host-copy-fallback-dialog';
import { HostDeleteDialog } from './host-delete-dialog';
import { HostFormDialog } from './host-form-dialog';
import { HostHttpConfirmDialog } from './host-http-confirm-dialog';
import { HostRotateDialog } from './host-rotate-dialog';
import type {
  useHostsAccess,
  useHostsCopyInstall,
  useHostsDelete,
  useHostsForm,
  useHostsRotate,
} from './use-hosts-actions';

type FormController = ReturnType<typeof useHostsForm>;
type AccessController = ReturnType<typeof useHostsAccess>;
type RotateController = ReturnType<typeof useHostsRotate>;
type DeleteController = ReturnType<typeof useHostsDelete>;
type CopyController = ReturnType<typeof useHostsCopyInstall>;

export function HostsFormLayer({
  form,
  access,
  hosts,
  latestVersion,
  onCloseAccess,
}: {
  form: FormController;
  access: AccessController;
  hosts: HostItem[];
  latestVersion: string;
  onCloseAccess: () => void;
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
      <HostCopyFallbackDialog
        open={Boolean(copy.fallback)}
        value={copy.fallback?.value ?? ''}
        retrying={copy.copyingId !== null}
        onOpenChange={(open) => {
          if (!open) copy.closeFallback();
        }}
        onRetry={() => void copy.retryFallback()}
      />
      <HostHttpConfirmDialog
        open={Boolean(copy.confirmHost)}
        title="复制安装命令"
        description="继续会以明文传输安装命令与主机凭据，建议改用 HTTPS。"
        onOpenChange={(open) => {
          if (!open) copy.cancelConfirm();
        }}
        onConfirm={copy.confirmCopy}
      />
    </>
  );
}
