import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { JsonObject } from '@/lib/api-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { hasCheckFeedback, type CheckOutcome } from '@/components/mcp/check-model';
import type { AggregationMember } from './aggregation-model';
import { notifyAggregationCheck, notifyMemberCheck } from './check-notify';

export interface AggregationCheckResult {
  name: string;
  outcomes: CheckOutcome[];
}

export function useAggregateMutations(id: number, aggregationName = '') {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [checkResult, setCheckResult] = React.useState<AggregationCheckResult | null>(null);
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregations });
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregation(id) });
  };
  const checkMutation = useMutation({
    mutationFn: (_previousMembers: AggregationMember[] = []) => api.checkMcpAggregation(id),
    onSuccess: (data, previousMembers) => {
      const outcomes = notifyAggregationCheck(data, previousMembers);
      setCheckResult(outcomes.some(hasCheckFeedback) ? { name: aggregationName, outcomes } : null);
      invalidate();
    },
    onError: (error) => toast.error('检查失败', errorMessage(error)),
  });
  const updateMutation = useMutation({
    mutationFn: (input: JsonObject) => api.updateMcpAggregation(id, input),
    onSuccess: () => invalidate(),
    onError: (error) => toast.error('更新失败', errorMessage(error)),
  });
  const deleteMutation = useMutation({
    mutationFn: () => api.deleteMcpAggregation(id),
    onSuccess: () => {
      toast.success('聚合已删除', '成员、Token 与工具开关已全部删除');
      void queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregations });
      // 删除后落静态类型页顶部（REPLACE，详情页不留在历史里），不从来路 state 推导。
      navigate('/aggregates?kind=mcp', { replace: true });
    },
    onError: (error) => toast.error('删除失败', errorMessage(error)),
  });
  const dismissCheckOutcomes = () => setCheckResult(null);
  return { checkMutation, updateMutation, deleteMutation, checkResult, dismissCheckOutcomes };
}

export function useMemberMutations(id: number) {
  const queryClient = useQueryClient();
  const [memberFeedback, setMemberFeedback] = React.useState<Record<number, CheckOutcome>>({});
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregations });
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregation(id) });
  };
  const checkMutation = useMutation({
    mutationFn: (member: AggregationMember) => api.checkMcpAggregationServer(id, member.id),
    onSuccess: (data, member) => {
      setMemberFeedback((prev) => ({ ...prev, [member.id]: notifyMemberCheck(data, member) }));
      invalidate();
    },
    onError: (error) => toast.error('检查失败', errorMessage(error)),
  });
  const updateMutation = useMutation({
    mutationFn: ({ member, input }: { member: AggregationMember; input: JsonObject }) =>
      api.updateMcpAggregationServer(id, member.id, input),
    onSuccess: () => invalidate(),
    onError: (error) => toast.error('更新成员失败', errorMessage(error)),
  });
  const deleteMutation = useMutation({
    mutationFn: (member: AggregationMember) => api.removeMcpAggregationServer(id, member.id),
    onSuccess: (_data, member) => {
      toast.success('成员已删除', member.name);
      setMemberFeedback((prev) => {
        const next = { ...prev };
        delete next[member.id];
        return next;
      });
      invalidate();
    },
    onError: (error) => toast.error('删除成员失败', errorMessage(error)),
  });
  const dismissMemberFeedback = (memberId: number) =>
    setMemberFeedback((prev) => {
      const next = { ...prev };
      delete next[memberId];
      return next;
    });
  return {
    checkMutation,
    updateMutation,
    deleteMutation,
    memberFeedback,
    dismissMemberFeedback,
  };
}
