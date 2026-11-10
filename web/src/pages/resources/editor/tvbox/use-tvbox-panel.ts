import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ResourceDetail } from '@/lib/api-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { useTvboxSummary } from './use-tvbox-data';
import type { TvboxRun } from './types';

function useTvboxPanelQueries() {
  const queryClient = useQueryClient();
  const summary = useTvboxSummary();
  const invalidate = React.useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.tvboxCheckSummary });
    void queryClient.invalidateQueries({ queryKey: queryKeys.tvboxCheckRuns });
  }, [queryClient]);
  return { summary, invalidate, queryClient };
}

function useTvboxPanelDialogs() {
  const [startOpen, setStartOpen] = React.useState(false);
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [templateOpen, setTemplateOpen] = React.useState(false);
  const [detailRunId, setDetailRunId] = React.useState<string | null>(null);
  const [cancelTarget, setCancelTarget] = React.useState<TvboxRun | null>(null);
  return {
    startOpen,
    setStartOpen,
    historyOpen,
    setHistoryOpen,
    templateOpen,
    setTemplateOpen,
    detailRunId,
    setDetailRunId,
    cancelTarget,
    setCancelTarget,
  };
}

function useTvboxStartAction(
  resource: ResourceDetail,
  invalidate: () => void,
  onStarted: (runId: string) => void,
) {
  return async (mode: 'all' | 'selected', sample: boolean) => {
    try {
      const result = (await api.runTvboxChecks({
        scope: { mode, resourceIds: mode === 'selected' ? [resource.id] : [] },
        sampleChannels: sample,
      })) as { run?: TvboxRun };
      toast.success('TVBox 体检已启动', `批次 ${result.run?.runId ?? ''}`);
      invalidate();
      if (result.run?.runId) onStarted(result.run.runId);
      return true;
    } catch (error) {
      toast.error('无法启动体检', errorMessage(error));
      return false;
    }
  };
}

function useTvboxCancelAction(
  invalidate: () => void,
  clear: () => void,
): (run: TvboxRun) => Promise<void> {
  return async (run) => {
    try {
      await api.cancelTvboxCheckRun(run.runId);
      toast.info('已取消体检批次', '已完成的结果会保留');
      clear();
      invalidate();
    } catch (error) {
      toast.error('取消失败', errorMessage(error));
    }
  };
}

export function useTvboxPanel(resource: ResourceDetail) {
  const queries = useTvboxPanelQueries();
  const dialogs = useTvboxPanelDialogs();
  const start = useTvboxStartAction(resource, queries.invalidate, dialogs.setDetailRunId);
  const cancel = useTvboxCancelAction(queries.invalidate, () => dialogs.setCancelTarget(null));
  return { ...queries, ...dialogs, start, cancel };
}
