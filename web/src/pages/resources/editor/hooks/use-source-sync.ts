import * as React from 'react';
import type { ResourceView } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { toast } from '@/lib/toast';
import { syncFailureMessage } from '../editor-save-errors';

/**
 * 来源同步（编辑器工具栏与「资源设置」弹窗共用）：确认弹窗、进行中态与错误都由本 hook 持有。
 * 同步请求的 revision 只走 If-Match，请求体不携带任何表单值。
 */
export function useSourceSync(resource: ResourceView, onSynced: () => Promise<unknown>) {
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [syncing, setSyncing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const run = async () => {
    setConfirmOpen(false);
    setSyncing(true);
    setError(null);
    try {
      const result = await api.syncResource(resource.id, undefined, resource.revision);
      toast.success('来源同步完成', result.data.changed ? '内容有变化，生成新版本' : '内容无变化');
      await onSynced();
    } catch (err) {
      const message = syncFailureMessage(err);
      setError(message);
      toast.error('同步失败', message);
    } finally {
      setSyncing(false);
    }
  };
  return { confirmOpen, setConfirmOpen, syncing, error, run };
}

export type SourceSync = ReturnType<typeof useSourceSync>;
