/*
 * 订阅节点测速分区：触发/重测 actions（从组件拆出，check:size 函数行数）。
 */
import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { errorMessage } from '@/lib/errors';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

export function useSpeedtestActions(aggregateId: number) {
  const queryClient = useQueryClient();
  const [triggering, setTriggering] = React.useState(false);
  const [retestingName, setRetestingName] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState('');

  const refresh = React.useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.aggregateSpeedtest(aggregateId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.aggregatesList() });
  }, [aggregateId, queryClient]);

  const trigger = React.useCallback(async () => {
    setActionError('');
    setTriggering(true);
    try {
      await api.speedtestTrigger(aggregateId);
      await refresh();
    } catch (error) {
      setActionError(errorMessage(error) || '发起测速失败');
    } finally {
      setTriggering(false);
    }
  }, [aggregateId, refresh]);

  const retest = React.useCallback(
    async (nodeName: string) => {
      setActionError('');
      setRetestingName(nodeName);
      try {
        await api.speedtestRetest(aggregateId, nodeName);
        await refresh();
      } catch (error) {
        setActionError(errorMessage(error) || '重测失败');
      } finally {
        setRetestingName(null);
      }
    },
    [aggregateId, refresh],
  );

  return { triggering, retestingName, actionError, trigger, retest };
}
