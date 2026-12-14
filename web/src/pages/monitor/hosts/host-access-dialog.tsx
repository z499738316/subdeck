import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { HostItem } from '../monitor-types';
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
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { hostIsHttps } from './hosts-command';
import { HostCommandBlock } from './host-command-block';
import { HostAutoUpdateSection } from './host-auto-update';
import { HostHttpConfirmDialog } from './host-http-confirm-dialog';
import { HostInstallDetails } from './host-install-details';
import { HostPingDetails } from './host-ping-details';
import { HostQuickAccessSection } from './host-quick-access';
import { HostTokenPanel } from './host-token-panel';
import { HostUpgradeNotice } from './host-upgrade-notice';
import {
  useHostAccessController,
  type HostAccessController,
  type HostCommandKind,
} from './use-host-access-actions';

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
    </>
  );
}

function HostCompatibilityNote() {
  return (
    <p className="text-hint text-dim">
      命令先下载安装脚本并校验 SHA-256 后执行；依赖与限制见「支持范围与安装失败处理」。
    </p>
  );
}

function HostInstallTroubleshoot() {
  return (
    <p data-testid="host-install-troubleshoot" className="text-hint text-dim">
      安装失败排查：无 sudo 且非 root 会提示需要 root 或 sudo 权限；noexec 临时目录（如群晖
      /tmp）会自动改用可执行目录，仍失败时按输出提示用 TMPDIR=/可写卷 重试。
    </p>
  );
}

function HostUninstallCommand({ controller }: { controller: HostAccessController }) {
  const actions = controller.commandActions;
  return (
    <>
      <h3 className="text-label font-semibold text-text-soft">卸载命令</h3>
      <HostCommandBlock
        title="卸载命令"
        code={actions.commands.uninstall}
        codeTestId="host-command-uninstall"
        copyLabel="复制卸载命令"
        copying={actions.busy === 'uninstall'}
        error={commandErrorFor(actions.error, 'uninstall')}
        manualValue={actions.manual?.kind === 'uninstall' ? actions.manual.value : null}
        onCopy={() => actions.requestCopy('uninstall')}
        onRetryManual={actions.retryManual}
        onCloseManual={actions.closeManual}
      />
      <p className="text-hint text-dim">
        卸载移除本机采集器、配置与调度，不删除 Subdeck 主机记录与历史；重复卸载会提示未安装。
      </p>
    </>
  );
}

function HostAdvanced({ controller }: { controller: HostAccessController }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <button
          type="button"
          data-testid="host-advanced"
          aria-expanded={open}
          className="flex min-h-10 w-full items-center justify-between gap-2 rounded-sm border border-border-soft bg-surface-sunken px-3 py-2.5 text-left text-label text-text-soft hover:bg-surface-hover"
        >
          高级 · 完整安装命令与支持信息
          <ChevronDown
            aria-hidden
            className={`size-4 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent
        data-testid="host-advanced-content"
        className="mt-3 flex flex-col gap-3 rounded-sm border border-border-soft p-3"
      >
        <h3 className="text-label font-semibold text-text-soft">完整安装命令</h3>
        <AccessSteps />
        <HostAccessCommands controller={controller} />
        <HostCompatibilityNote />
        <HostInstallTroubleshoot />
        <HostUninstallCommand controller={controller} />
        <HostInstallDetails />
        <HostPingDetails />
      </CollapsibleContent>
    </Collapsible>
  );
}

function HostHttpWarning() {
  return (
    <div
      role="alert"
      data-testid="host-http-warning"
      className="rounded-sm border border-warn/40 bg-warn-soft px-3 py-2 text-meta text-warn"
    >
      当前不是 HTTPS：短命令与下载不可用；完整命令在「高级」内，复制前需确认。
    </div>
  );
}

function HostAccessBody({
  host,
  latestVersion,
  controller,
  onRotate,
  onAutoUpdateChange,
}: {
  host: HostItem;
  latestVersion: string;
  controller: HostAccessController;
  onRotate: (host: HostItem) => void;
  onAutoUpdateChange?: (host: HostItem) => void;
}) {
  const { tokenActions, quickActions } = controller;
  const https = hostIsHttps();
  return (
    <DialogBody className="flex flex-col gap-4">
      {https ? null : <HostHttpWarning />}
      <HostUpgradeNotice host={host} latestVersion={latestVersion} />
      <HostAutoUpdateSection host={host} onAutoUpdateChange={onAutoUpdateChange} />
      <HostQuickAccessSection https={https} actions={quickActions} />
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
        onRotate={() => onRotate(host)}
        onRetry={tokenActions.retry}
      />
      <HostAdvanced controller={controller} />
    </DialogBody>
  );
}

function HostAccessDialogInner({
  host,
  latestVersion,
  open,
  onOpenChange,
  onClose,
  onRotate,
  onAutoUpdateChange,
}: {
  host: HostItem;
  latestVersion: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClose: () => void;
  onRotate: (host: HostItem) => void;
  onAutoUpdateChange?: (host: HostItem) => void;
}) {
  const controller = useHostAccessController(host, onClose);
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
              {host.name} · 短命令 30
              分钟内有效，仅能成功打开一次；token、脚本与离线包含凭据，用后删除。
            </DialogDescription>
          </DialogHeader>
          <HostAccessBody
            host={host}
            latestVersion={latestVersion}
            controller={controller}
            onRotate={onRotate}
            onAutoUpdateChange={onAutoUpdateChange}
          />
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
  latestVersion = '',
  open,
  onOpenChange,
  onClose,
  onRotate = () => undefined,
  onAutoUpdateChange,
}: {
  host: HostItem | null;
  /** 服务端当前发布版本；传入且主机版本更低时显示升级提示。 */
  latestVersion?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClose: () => void;
  /** token 行「轮换」：复用主机列表的轮换确认流程。 */
  onRotate?: (host: HostItem) => void;
  /** 自动升级切换成功：回写缓存并刷新列表。 */
  onAutoUpdateChange?: (host: HostItem) => void;
}) {
  if (!host) return null;
  return (
    <HostAccessDialogInner
      host={host}
      latestVersion={latestVersion}
      open={open}
      onOpenChange={onOpenChange}
      onClose={onClose}
      onRotate={onRotate}
      onAutoUpdateChange={onAutoUpdateChange}
    />
  );
}
