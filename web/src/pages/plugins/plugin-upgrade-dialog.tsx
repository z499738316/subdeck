import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { HOST_API_LABELS, PUBLIC_HTTP_RISK_TEXT, errorLabel } from './plugin-ui-model';

interface PermissionAdded {
  networkAdded: string[];
  hostApiAdded: string[];
  allowPrivateNetworkAdded: boolean;
  publicHttpAdded: boolean;
  hasAdded: boolean;
}

interface UpgradeResultView {
  currentVersion: string;
  targetVersion?: string;
  updateAvailable: boolean;
  needsMigrate?: boolean;
  permissionAdded?: PermissionAdded;
  error?: { code: string; message: string };
}

function useUpgradeDialog(open: boolean, pluginId: string, onOpenChange: (open: boolean) => void) {
  const queryClient = useQueryClient();
  const [ack, setAck] = useState(false);
  const [backup, setBackup] = useState(true);
  const check = useMutation({
    mutationFn: () => api.checkPluginUpdates({}),
    retry: false,
  });
  useEffect(() => {
    if (!open) return;
    setAck(false);
    setBackup(true);
    check.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 打开时检查一次
  }, [open]);
  const result = check.data?.data.results.find((item) => item.pluginId === pluginId) || null;
  const latest = useRef({ pluginId, result, backup, onOpenChange });
  latest.current = { pluginId, result, backup, onOpenChange };
  const upgrade = useMutation({
    mutationFn: async () => {
      const current = latest.current;
      const currentResult = current.result;
      if (!currentResult?.updateAvailable) throw new Error('当前没有可用更新');
      return api.upgradePluginHostGit(current.pluginId, {
        sourceKind: 'git',
        repoUrl: '',
        ...(currentResult.targetRef ? { ref: currentResult.targetRef } : {}),
        ...(currentResult.targetCommit ? { expectedCommit: currentResult.targetCommit } : {}),
        acknowledgeRisk: true,
        acknowledgePermissions: Boolean(currentResult.permissionAdded?.hasAdded),
        preUpgradeBackup: currentResult.needsMigrate ? true : current.backup,
      });
    },
    retry: false,
    onSuccess: (response) => {
      void queryClient.invalidateQueries({ queryKey: ['extensions'] });
      toast.success('升级成功', `当前版本 v${response.data.version}`);
      latest.current.onOpenChange(false);
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: ['extensions'] });
      toast.error('升级失败', errorMessage(error));
    },
  });
  return { ack, setAck, backup, setBackup, check, result, upgrade };
}

function UpgradeHeader({
  pluginName,
  result,
}: {
  pluginName: string;
  result: { currentVersion: string; targetVersion?: string } | null;
}) {
  return (
    <DialogHeader>
      <DialogTitle>升级 {pluginName}</DialogTitle>
      <DialogDescription>
        {result?.targetVersion
          ? `当前版本 v${result.currentVersion} 升级到 v${result.targetVersion}；失败自动回滚`
          : '检查可升级版本'}
      </DialogDescription>
    </DialogHeader>
  );
}

function UpgradePermissionsNote({ added }: { added?: PermissionAdded }) {
  const addedItems = [
    ...(added?.publicHttpAdded ? ['公共 HTTP 路由'] : []),
    ...(added?.allowPrivateNetworkAdded ? ['访问内网面板'] : []),
    ...(added?.networkAdded || []),
    ...(added?.hostApiAdded || []).map((item) => HOST_API_LABELS[item] || item),
  ];
  if (!added?.hasAdded) return <div className="text-meta text-muted">权限无变化</div>;
  const contentRisk = (added?.hostApiAdded || []).includes('subscriptions.content.write');
  return (
    <div className="rounded-sm border border-warn bg-warn-soft p-2 text-meta text-text-soft">
      新版本新增以下权限，需重新确认：{addedItems.join('、')}
      {contentRisk ? (
        <div className="mt-1 text-warn">可修改公开订阅输出，请确认插件可信</div>
      ) : null}
      {added?.publicHttpAdded ? (
        <div className="mt-1 text-warn">{PUBLIC_HTTP_RISK_TEXT}</div>
      ) : null}
    </div>
  );
}

function UpgradeChecks({
  result,
  ack,
  onAck,
  backup,
  onBackup,
}: {
  result: UpgradeResultView;
  ack: boolean;
  onAck: (value: boolean) => void;
  backup: boolean;
  onBackup: (value: boolean) => void;
}) {
  return (
    <>
      <div className="font-mono text-label text-text">
        v{result.currentVersion} → v{result.targetVersion}
      </div>
      <UpgradePermissionsNote added={result.permissionAdded} />
      {result.needsMigrate ? (
        <div className="rounded-sm border border-warn bg-warn-soft p-2 text-meta text-text-soft">
          将执行数据迁移，升级前强制创建数据快照（不可取消）
        </div>
      ) : (
        <label
          htmlFor="plugin-upgrade-backup"
          className="flex items-center gap-2 text-label text-text-soft"
        >
          <Checkbox
            id="plugin-upgrade-backup"
            checked={backup}
            onCheckedChange={(value) => onBackup(value === true)}
          />
          升级前备份插件数据
        </label>
      )}
      <div className="text-meta text-dim">升级失败会自动回滚到当前版本并恢复原运行状态。</div>
      <label
        htmlFor="plugin-upgrade-ack"
        className="flex items-center gap-2 text-label text-text-soft"
      >
        <Checkbox
          id="plugin-upgrade-ack"
          checked={ack}
          onCheckedChange={(value) => onAck(value === true)}
        />
        {result.permissionAdded?.hasAdded ? '我已知晓新增权限，确认升级' : '我已知晓风险，确认升级'}
      </label>
    </>
  );
}

function UpgradeBody({
  check,
  onRetry,
  result,
  ack,
  onAck,
  backup,
  onBackup,
  upgradeError,
}: {
  check: { isPending: boolean; isError: boolean; error: unknown };
  onRetry: () => void;
  result: UpgradeResultView | null;
  ack: boolean;
  onAck: (value: boolean) => void;
  backup: boolean;
  onBackup: (value: boolean) => void;
  upgradeError: { isError: boolean; error: unknown };
}) {
  return (
    <DialogBody className="space-y-3">
      {check.isPending ? <LoadingState variant="form" rows={4} label="正在读取更新信息" /> : null}
      {check.isError ? <ErrorState compact error={check.error} onRetry={onRetry} /> : null}
      {result && !result.updateAvailable ? (
        <div className="text-body text-muted">
          {result.error
            ? `${errorLabel(result.error.code)}：${result.error.message}`
            : '当前已是最新版本或无法升级。'}
        </div>
      ) : null}
      {result?.updateAvailable ? (
        <UpgradeChecks
          result={result}
          ack={ack}
          onAck={onAck}
          backup={backup}
          onBackup={onBackup}
        />
      ) : null}
      {upgradeError.isError ? (
        <div
          role="alert"
          className="rounded-sm border border-danger/40 bg-danger-soft p-2 text-meta text-danger"
        >
          {errorMessage(upgradeError.error)}
        </div>
      ) : null}
    </DialogBody>
  );
}

function UpgradeFooter({
  updateAvailable,
  pending,
  ack,
  onClose,
  onConfirm,
}: {
  updateAvailable: boolean;
  pending: boolean;
  ack: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <DialogFooter>
      <Button variant="secondary" disabled={pending} onClick={onClose}>
        关闭
      </Button>
      {updateAvailable ? (
        <Button
          variant="primary"
          loading={pending}
          loadingLabel="升级中"
          disabled={!ack}
          onClick={onConfirm}
        >
          确认升级
        </Button>
      ) : null}
    </DialogFooter>
  );
}

export interface PluginUpgradeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pluginId: string;
  pluginName: string;
}

export function PluginUpgradeDialog({
  open,
  onOpenChange,
  pluginId,
  pluginName,
}: PluginUpgradeDialogProps) {
  const controller = useUpgradeDialog(open, pluginId, onOpenChange);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!controller.upgrade.isPending) onOpenChange(next);
      }}
    >
      <DialogContent
        size="md"
        data-testid="dialog-plugin-upgrade"
        hideClose={controller.upgrade.isPending}
      >
        <UpgradeHeader pluginName={pluginName} result={controller.result} />
        <UpgradeBody
          check={controller.check}
          onRetry={() => controller.check.mutate()}
          result={controller.result}
          ack={controller.ack}
          onAck={controller.setAck}
          backup={controller.backup}
          onBackup={controller.setBackup}
          upgradeError={controller.upgrade}
        />
        <UpgradeFooter
          updateAvailable={Boolean(controller.result?.updateAvailable)}
          pending={controller.upgrade.isPending}
          ack={controller.ack}
          onClose={() => onOpenChange(false)}
          onConfirm={() => controller.upgrade.mutate()}
        />
      </DialogContent>
    </Dialog>
  );
}
