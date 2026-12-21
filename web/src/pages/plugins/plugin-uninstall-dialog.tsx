import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import type { PluginHostSummary } from '@/lib/contracts/generated';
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
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import { pluginTitle } from '@/lib/plugin-name';
import { errorLabel } from './plugin-ui-model';

export interface PluginUninstallDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  plugin: PluginHostSummary | null;
}

function confirmNameError(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const item = error.fieldErrors.find((entry) => entry.path.endsWith('confirmName'));
  return (
    item?.message ||
    (error.code === 'validation_failed' || error.code === 'invalid_params' ? error.message : null)
  );
}

function useUninstallDialog(
  open: boolean,
  plugin: PluginHostSummary | null,
  onOpenChange: (open: boolean) => void,
) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [deleteData, setDeleteData] = useState(false);
  const latest = useRef({ plugin, name, deleteData, onOpenChange });
  latest.current = { plugin, name, deleteData, onOpenChange };
  const mutation = useMutation({
    mutationFn: async () => {
      const current = latest.current;
      if (!current.plugin) throw new Error('插件不存在');
      return api.uninstallPluginHost(current.plugin.id, {
        confirmName: current.name,
        deleteData: current.deleteData,
      });
    },
    retry: false,
    onSuccess: () => {
      const current = latest.current;
      void queryClient.invalidateQueries({ queryKey: ['extensions'] });
      toast.success('卸载成功', current.deleteData ? '插件数据已删除' : '插件数据已保留');
      current.onOpenChange(false);
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: ['extensions'] });
      toast.error('卸载失败', errorMessage(error) || errorLabel((error as ApiError)?.code || ''));
    },
  });
  useEffect(() => {
    if (open) {
      setName('');
      setDeleteData(false);
      mutation.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅在打开时重置
  }, [open]);
  return { name, setName, deleteData, setDeleteData, mutation };
}

function UninstallNameField({
  plugin,
  name,
  onName,
  error,
}: {
  plugin: PluginHostSummary;
  name: string;
  onName: (value: string) => void;
  error: string | null;
}) {
  // 名称确认以服务端为准；提示名 = 当前显示名（未设置时为 manifest 名）。
  return (
    <FormField
      label="输入插件名称以确认"
      required
      hint={`请输入 ${pluginTitle(plugin)}`}
      error={error}
    >
      <Input
        autoComplete="off"
        spellCheck={false}
        data-testid="plugin-uninstall-name"
        value={name}
        onChange={(event) => onName(event.target.value)}
      />
    </FormField>
  );
}

function DeleteDataOption({
  plugin,
  deleteData,
  onDeleteData,
}: {
  plugin: PluginHostSummary;
  deleteData: boolean;
  onDeleteData: (value: boolean) => void;
}) {
  return (
    <>
      {!deleteData ? (
        <p className="text-meta text-muted">
          默认保留插件数据目录 plugins-data/{plugin.id}/（含数据与日志）；重新安装同 ID
          插件可继续使用。
        </p>
      ) : null}
      <label
        htmlFor="plugin-uninstall-delete-data"
        className="flex items-center gap-2 text-label text-text-soft"
      >
        <Checkbox
          id="plugin-uninstall-delete-data"
          checked={deleteData}
          data-testid="plugin-uninstall-delete-data"
          onCheckedChange={(value) => onDeleteData(value === true)}
        />
        同时删除插件数据（含日志与临时文件）
      </label>
      {deleteData ? (
        <div
          role="note"
          className="flex gap-2 rounded-sm border border-danger/40 bg-danger-soft p-2 text-meta text-danger"
        >
          <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          勾选后 plugins-data/{plugin.id}/ 将被永久删除，包含数据、日志与临时文件，不可恢复。
        </div>
      ) : null}
    </>
  );
}

function UninstallBody({
  plugin,
  name,
  onName,
  deleteData,
  onDeleteData,
  nameError,
  generalError,
}: {
  plugin: PluginHostSummary;
  name: string;
  onName: (value: string) => void;
  deleteData: boolean;
  onDeleteData: (value: boolean) => void;
  nameError: string | null;
  generalError: string | null;
}) {
  return (
    <DialogBody className="space-y-4">
      <UninstallNameField plugin={plugin} name={name} onName={onName} error={nameError} />
      <DeleteDataOption plugin={plugin} deleteData={deleteData} onDeleteData={onDeleteData} />
      {generalError ? (
        <div role="alert" className="text-meta text-danger">
          {generalError}
        </div>
      ) : null}
    </DialogBody>
  );
}

function UninstallFooter({
  pending,
  name,
  deleteData,
  onCancel,
  onConfirm,
}: {
  pending: boolean;
  name: string;
  deleteData: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <DialogFooter>
      <Button variant="secondary" disabled={pending} onClick={onCancel}>
        取消
      </Button>
      <Button
        variant="danger"
        loading={pending}
        loadingLabel="卸载中"
        disabled={!name.trim()}
        onClick={onConfirm}
      >
        {deleteData ? '卸载并删除数据' : '卸载插件'}
      </Button>
    </DialogFooter>
  );
}

export function PluginUninstallDialog({ open, onOpenChange, plugin }: PluginUninstallDialogProps) {
  const controller = useUninstallDialog(open, plugin, onOpenChange);
  const nameError = confirmNameError(controller.mutation.error);
  const generalError =
    controller.mutation.isError && !nameError ? errorMessage(controller.mutation.error) : null;
  if (!plugin) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!controller.mutation.isPending) onOpenChange(next);
      }}
    >
      <DialogContent
        size="sm"
        data-testid="dialog-plugin-uninstall"
        hideClose={controller.mutation.isPending}
      >
        <DialogHeader>
          <DialogTitle>卸载插件</DialogTitle>
          <DialogDescription>
            插件「{pluginTitle(plugin)}」v{plugin.version}{' '}
            的代码、版本目录、配置与快照将被删除；此操作不可撤销。
          </DialogDescription>
        </DialogHeader>
        <UninstallBody
          plugin={plugin}
          name={controller.name}
          onName={controller.setName}
          deleteData={controller.deleteData}
          onDeleteData={controller.setDeleteData}
          nameError={nameError}
          generalError={generalError}
        />
        <UninstallFooter
          pending={controller.mutation.isPending}
          name={controller.name}
          deleteData={controller.deleteData}
          onCancel={() => onOpenChange(false)}
          onConfirm={() => controller.mutation.mutate()}
        />
      </DialogContent>
    </Dialog>
  );
}
