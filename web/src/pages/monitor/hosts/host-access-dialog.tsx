import type { HostItem } from '@/lib/api-types';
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
import { useMe } from '@/hooks/use-data';
import { hostIsHttps } from './hosts-command';
import { HostCommandBlock } from './host-command-block';
import { HostHttpConfirmDialog } from './host-http-confirm-dialog';
import { HostInstallDetails } from './host-install-details';
import { HostPingDetails } from './host-ping-details';
import { HostQuickAccessSection } from './host-quick-access';
import { HostTokenPanel } from './host-token-panel';
import {
  useHostAccessController,
  type HostAccessController,
  type HostCommandKind,
} from './use-host-access-actions';

const COMPAT_LINES = [
  '完整安装命令先下载安装脚本并校验 SHA-256，再执行；不使用 curl | sh。',
  '下载强制 HTTPS 并校验证书、禁止重定向；需要 curl 或 GNU wget（busybox wget/uclient-fetch 不支持，OpenWrt 请先安装 curl 或 GNU wget）。',
  '仅 64 位 Linux：x86_64 / aarch64；32 位 ARM 不支持。',
  '延迟探测默认目标 223.5.5.5；需 root/CAP_NET_RAW，无权限时延迟/丢包「—」，主指标照常上报。',
];

function AccessSteps() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-meta text-muted">
      <span>
        <b className="mr-1 text-text">1</b>复制命令
      </span>
      <span>
        <b className="mr-1 text-text">2</b>在目标主机执行
      </span>
      <span>
        <b className="mr-1 text-text">3</b>等待首次上报（2 分钟内）
      </span>
    </div>
  );
}

function CompatNotes() {
  return (
    <ul className="space-y-1 text-hint text-dim">
      {COMPAT_LINES.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

function commandErrorFor(
  error: { kind: HostCommandKind; message: string } | null,
  kind: HostCommandKind,
) {
  return error?.kind === kind ? error.message : null;
}

function HostAccessCommands({ controller }: { controller: HostAccessController }) {
  const actions = controller.commandActions;
  return (
    <>
      <HostCommandBlock
        title="安装命令（root 直接执行）"
        code={actions.commands.root}
        codeTestId="host-command-install-root"
        copyLabel="复制安装命令（root）"
        copying={actions.busy === 'root'}
        error={commandErrorFor(actions.error, 'root')}
        manualValue={actions.manual?.kind === 'root' ? actions.manual.value : null}
        onCopy={() => actions.requestCopy('root')}
        onRetryManual={actions.retryManual}
        onCloseManual={actions.closeManual}
      />
      <HostCommandBlock
        title="安装命令（sudo 执行）"
        code={actions.commands.sudo}
        codeTestId="host-command-install-sudo"
        copyLabel="复制安装命令（sudo）"
        copying={actions.busy === 'sudo'}
        error={commandErrorFor(actions.error, 'sudo')}
        manualValue={actions.manual?.kind === 'sudo' ? actions.manual.value : null}
        onCopy={() => actions.requestCopy('sudo')}
        onRetryManual={actions.retryManual}
        onCloseManual={actions.closeManual}
      />
      <CompatNotes />
    </>
  );
}

function HostAccessBody({
  host,
  version,
  controller,
}: {
  host: HostItem;
  version: string;
  controller: HostAccessController;
}) {
  const { tokenActions, commandActions, quickActions } = controller;
  return (
    <DialogBody className="flex flex-col gap-4">
      {!hostIsHttps() ? (
        <div
          role="alert"
          data-testid="host-http-warning"
          className="rounded-sm border border-warn/40 bg-warn-soft px-3 py-2 text-meta text-warn"
        >
          当前连接不是 HTTPS：安装命令与完整 token
          会以明文传输；短命令与下载不可用；复制完整安装命令或 token 前需再次确认。
        </div>
      ) : null}
      <HostQuickAccessSection https={hostIsHttps()} version={version} actions={quickActions} />
      <h3 className="text-label font-semibold text-text-soft">完整安装命令</h3>
      <AccessSteps />
      <HostAccessCommands controller={controller} />
      <HostInstallDetails />
      <HostPingDetails />
      <HostTokenPanel
        host={host}
        token={tokenActions.token}
        visible={tokenActions.visible}
        loading={tokenActions.loading}
        copying={tokenActions.copying}
        copyFailed={tokenActions.copyFailed}
        error={tokenActions.error}
        onView={tokenActions.view}
        onCopy={tokenActions.copy}
        onRetry={tokenActions.retry}
      />
      <HostCommandBlock
        title="卸载命令"
        code={commandActions.commands.uninstall}
        codeTestId="host-command-uninstall"
        copyLabel="复制卸载命令"
        copying={commandActions.busy === 'uninstall'}
        error={commandErrorFor(commandActions.error, 'uninstall')}
        manualValue={
          commandActions.manual?.kind === 'uninstall' ? commandActions.manual.value : null
        }
        onCopy={() => commandActions.requestCopy('uninstall')}
        onRetryManual={commandActions.retryManual}
        onCloseManual={commandActions.closeManual}
      />
      <p className="text-hint text-dim">
        卸载移除本机采集器、配置与调度，不删除 Subdeck 主机记录与历史；重复卸载会提示未安装。
      </p>
    </DialogBody>
  );
}

function HostAccessDialogInner({
  host,
  open,
  onOpenChange,
  onClose,
}: {
  host: HostItem;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClose: () => void;
}) {
  const controller = useHostAccessController(host, onClose);
  const me = useMe();
  const version = typeof me.data?.version === 'string' ? me.data.version : '';
  const handleOpenChange = (next: boolean) => {
    if (!next) controller.close();
    onOpenChange(next);
  };
  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent size="lg" data-testid="dialog-host-access">
          <DialogHeader>
            <DialogTitle>接入信息</DialogTitle>
            <DialogDescription>
              {host.name} · 安装命令与下载文件包含主机 token，token
              只显示脱敏值；用复制按钮获取完整命令。
            </DialogDescription>
          </DialogHeader>
          <HostAccessBody host={host} version={version} controller={controller} />
          <DialogFooter>
            <Button variant="secondary" onClick={() => handleOpenChange(false)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <HostHttpConfirmDialog
        open={Boolean(controller.confirm)}
        title={controller.confirm?.label ?? '复制'}
        description="继续会以明文传输安装命令与主机凭据，建议改用 HTTPS。"
        onOpenChange={controller.setConfirmOpen}
        onConfirm={controller.confirmCopy}
      />
    </>
  );
}

/** 接入信息对话框：默认脱敏；完整 token 只在主动查看/复制成功失败时出现。 */
export function HostAccessDialog({
  host,
  open,
  onOpenChange,
  onClose,
}: {
  host: HostItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClose: () => void;
}) {
  if (!host) return null;
  return (
    <HostAccessDialogInner host={host} open={open} onOpenChange={onOpenChange} onClose={onClose} />
  );
}
