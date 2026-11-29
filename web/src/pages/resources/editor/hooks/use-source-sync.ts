import * as React from 'react';
import type { ResourceDetail } from '@/lib/api-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';

/**
 * 来源同步（编辑器工具栏与「资源设置」弹窗共用）：确认弹窗、进行中态与错误都由本 hook 持有。
 * 同步请求只带 revision，不携带来源地址等任何表单值。
 */
export function useSourceSync(resource: ResourceDetail, onSynced: () => Promise<unknown>) {
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [syncing, setSyncing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const run = async () => {
    setConfirmOpen(false);
    setSyncing(true);
    setError(null);
    try {
      const result = (await api.syncResource(resource.id, { revision: resource.revision })) as {
        changed?: boolean;
      };
      toast.success(result.changed ? '来源已同步并生成新版本' : '来源已检查，内容无变化');
      await onSynced();
    } catch (err) {
      setError(errorMessage(err));
      toast.error('同步失败', errorMessage(err));
    } finally {
      setSyncing(false);
    }
  };
  return { confirmOpen, setConfirmOpen, syncing, error, run };
}

export type SourceSync = ReturnType<typeof useSourceSync>;
