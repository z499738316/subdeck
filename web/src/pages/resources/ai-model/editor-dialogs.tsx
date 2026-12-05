import { useState } from 'react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { api } from '@/lib/api';
import type { ResourceView } from '@/lib/contracts/generated';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';

/** 只读取 resource.id 的结构视图；旧编辑器与集群编辑器都可传入。 */
export interface EditorDialogView {
  resource: Pick<ResourceView, 'id' | 'revision'>;
}

export function DuplicateModelDialog({
  editor,
  resourceId,
  open,
  onOpenChange,
  onDuplicated,
}: {
  editor?: EditorDialogView;
  resourceId?: number | string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDuplicated: (id: number | string) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setPending(true);
    setError(null);
    try {
      const response = await api.duplicateResource(resourceId ?? editor?.resource.id ?? '');
      toast.success('副本已创建');
      onOpenChange(false);
      onDuplicated(response.data.resource.id);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setPending(false);
    }
  };

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => (!pending ? onOpenChange(next) : undefined)}
      title="创建 AI 模型副本？"
      description="副本使用已保存的配置（含端点、密钥、计费）。当前未保存的修改不会进入副本；创建后将打开副本编辑器。"
      confirmLabel="创建副本"
      loading={pending}
      error={error}
      onConfirm={() => void run()}
    />
  );
}

export function DeleteModelDialog({
  editor,
  resourceId,
  open,
  onOpenChange,
  onDeleted,
}: {
  editor?: EditorDialogView;
  resourceId?: number | string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setPending(true);
    setError(null);
    try {
      await api.deleteResource(
        resourceId ?? editor?.resource.id ?? '',
        editor?.resource.revision ?? null,
      );
      toast.success('AI 模型已删除');
      onOpenChange(false);
      onDeleted();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setPending(false);
    }
  };

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => (!pending ? onOpenChange(next) : undefined)}
      title="删除该 AI 模型？"
      description="模型内所有模型行、密钥配置与版本历史将一并删除，引用它的聚合会跳过该模型；访问日志保留。删除后不可恢复。"
      confirmLabel="删除 AI 模型"
      tone="danger"
      requireCheckbox="我了解该 AI 模型及其模型行、版本历史、上游密钥将被删除，且不可恢复。"
      loading={pending}
      error={error}
      onConfirm={() => void run()}
    />
  );
}
