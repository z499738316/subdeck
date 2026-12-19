import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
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
import { errorLabel } from './plugin-ui-model';

function needsDataConfirm(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.code === 'data_loss_confirmation' || error.code === 'confirmation_required')
  );
}

function useRollbackDialog(open: boolean, pluginId: string, onOpenChange: (open: boolean) => void) {
  const queryClient = useQueryClient();
  const [confirmDataLoss, setConfirmDataLoss] = useState(false);
  const [checked, setChecked] = useState(false);
  const query = useQuery({
    queryKey: ['extensions', 'plugin', pluginId],
    queryFn: ({ signal }) => api.extensionPlugin(pluginId, signal),
    enabled: open,
  });
  useEffect(() => {
    if (open) {
      setConfirmDataLoss(false);
      setChecked(false);
    }
  }, [open]);
  const latest = useRef({
    pluginId,
    confirmDataLoss,
    previousVersion: query.data?.data?.previousVersion || '',
    onOpenChange,
  });
  latest.current = {
    pluginId,
    confirmDataLoss,
    previousVersion: query.data?.data?.previousVersion || '',
    onOpenChange,
  };
  const mutation = useMutation({
    mutationFn: () => {
      const current = latest.current;
      return api.rollbackPluginHost(current.pluginId, {
        ...(current.confirmDataLoss ? { acknowledgeDataLoss: true, acknowledgeRisk: true } : {}),
      });
    },
    retry: false,
    onSuccess: () => {
      const current = latest.current;
      void queryClient.invalidateQueries({ queryKey: ['extensions'] });
      toast.success('回滚成功', `当前版本 v${current.previousVersion}`);
      current.onOpenChange(false);
    },
    onError: (error) => {
      if (needsDataConfirm(error) && !latest.current.confirmDataLoss) {
        setConfirmDataLoss(true);
        setChecked(false);
        return;
      }
      void queryClient.invalidateQueries({ queryKey: ['extensions'] });
      toast.error('回滚失败', errorMessage(error));
    },
  });
  return { query, mutation, confirmDataLoss, setConfirmDataLoss, checked, setChecked };
}

function RollbackHeader({
  pluginName,
  previous,
  showDataConfirm,
}: {
  pluginName: string;
  previous: string;
  showDataConfirm: boolean;
}) {
  return (
    <DialogHeader>
      <DialogTitle>
        {previous ? `回滚到 v${previous}？${showDataConfirm ? '将恢复旧数据' : ''}` : '回滚'}
      </DialogTitle>
      <DialogDescription>
        {previous
          ? `插件「${pluginName}」将停止并切换到上一版本 v${previous}，使用保留的版本目录与依赖；失败会自动切回当前版本并置为异常。`
          : '正在读取回滚信息。'}
      </DialogDescription>
    </DialogHeader>
  );
}

function RollbackDataConfirm({
  checked,
  onChecked,
}: {
  checked: boolean;
  onChecked: (value: boolean) => void;
}) {
  return (
    <>
      <div
        role="alert"
        className="flex gap-2 rounded-sm border border-danger/40 bg-danger-soft p-2 text-meta text-danger"
      >
        <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        回滚会恢复升级前的数据快照，升级后产生的数据将丢失且不可恢复。
      </div>
      <label
        htmlFor="plugin-rollback-data-loss"
        className="flex items-center gap-2 text-label text-text-soft"
      >
        <Checkbox
          id="plugin-rollback-data-loss"
          checked={checked}
          onCheckedChange={(value) => onChecked(value === true)}
        />
        我知晓升级后的数据将丢失
      </label>
    </>
  );
}

function RollbackError({
  error,
  currentVersion,
  rolled,
}: {
  error: unknown;
  currentVersion: string;
  rolled: boolean;
}) {
  return (
    <div
      role="alert"
      className="rounded-sm border border-danger/40 bg-danger-soft p-2 text-meta text-danger"
    >
      {errorLabel((error as ApiError)?.code || '')}：{errorMessage(error)}
      {rolled ? ` 已自动切回 v${currentVersion}，插件置为异常，请查看日志。` : ''}
    </div>
  );
}

function RollbackBody({
  query,
  mutation,
  hasDetail,
  currentVersion,
  previous,
  showDataConfirm,
  checked,
  onChecked,
  rolled,
}: {
  query: { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown };
  mutation: { isError: boolean; error: unknown };
  hasDetail: boolean;
  currentVersion: string;
  previous: string;
  showDataConfirm: boolean;
  checked: boolean;
  onChecked: (value: boolean) => void;
  rolled: boolean;
}) {
  return (
    <DialogBody className="space-y-3">
      {query.isPending ? <LoadingState variant="form" rows={3} label="正在读取版本信息" /> : null}
      {query.isError ? (
        <ErrorState compact error={query.error} onRetry={() => void query.refetch()} />
      ) : null}
      {hasDetail && !previous ? (
        <div className="text-body text-muted">当前没有可回滚的上一版本。</div>
      ) : null}
      {hasDetail && previous ? (
        <>
          <div className="font-mono text-label text-text">
            v{currentVersion} → v{previous}
          </div>
          {showDataConfirm ? <RollbackDataConfirm checked={checked} onChecked={onChecked} /> : null}
          {mutation.isError ? (
            <RollbackError error={mutation.error} currentVersion={currentVersion} rolled={rolled} />
          ) : null}
        </>
      ) : null}
    </DialogBody>
  );
}

function RollbackFooter({
  hasPrevious,
  showDataConfirm,
  checked,
  pending,
  onClose,
  onConfirm,
}: {
  hasPrevious: boolean;
  showDataConfirm: boolean;
  checked: boolean;
  pending: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <DialogFooter>
      <Button variant="secondary" disabled={pending} onClick={onClose}>
        取消
      </Button>
      {hasPrevious ? (
        <Button
          variant={showDataConfirm ? 'danger' : 'primary'}
          loading={pending}
          loadingLabel="回滚中"
          disabled={showDataConfirm && !checked}
          onClick={onConfirm}
        >
          {showDataConfirm ? '确认回滚并恢复数据' : '确认回滚'}
        </Button>
      ) : null}
    </DialogFooter>
  );
}

export interface PluginRollbackDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pluginId: string;
  pluginName: string;
}

export function PluginRollbackDialog({
  open,
  onOpenChange,
  pluginId,
  pluginName,
}: PluginRollbackDialogProps) {
  const controller = useRollbackDialog(open, pluginId, onOpenChange);
  const detail = controller.query.data?.data;
  const previous = detail?.previousVersion || '';
  const error = controller.mutation.error;
  const showDataConfirm = controller.confirmDataLoss || needsDataConfirm(error);
  const rolled =
    error instanceof ApiError && error.details && typeof error.details === 'object'
      ? (error.details as { rolledBack?: unknown }).rolledBack === true
      : false;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!controller.mutation.isPending) onOpenChange(next);
      }}
    >
      <DialogContent
        size="md"
        data-testid="dialog-plugin-rollback"
        hideClose={controller.mutation.isPending}
      >
        <RollbackHeader
          pluginName={pluginName}
          previous={previous}
          showDataConfirm={showDataConfirm}
        />
        <RollbackBody
          query={controller.query}
          mutation={controller.mutation}
          hasDetail={Boolean(detail)}
          currentVersion={detail?.currentVersion || ''}
          previous={previous}
          showDataConfirm={showDataConfirm}
          checked={controller.checked}
          onChecked={controller.setChecked}
          rolled={rolled}
        />
        <RollbackFooter
          hasPrevious={Boolean(detail) && Boolean(previous)}
          showDataConfirm={showDataConfirm}
          checked={controller.checked}
          pending={controller.mutation.isPending}
          onClose={() => onOpenChange(false)}
          onConfirm={() => controller.mutation.mutate()}
        />
      </DialogContent>
    </Dialog>
  );
}
