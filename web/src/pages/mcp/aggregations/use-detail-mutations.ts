import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { JsonObject } from '@/lib/api-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import type { AggregationMember } from './aggregation-model';
import { notifyAggregationCheck, notifyMemberCheck } from './check-notify';

export function useAggregateMutations(id: number) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregations });
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregation(id) });
  };
  const checkMutation = useMutation({
    mutationFn: () => api.checkMcpAggregation(id),
    onSuccess: (data) => {
      notifyAggregationCheck(data);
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
      navigate('/aggregates?kind=mcp', { replace: true });
    },
    onError: (error) => toast.error('删除失败', errorMessage(error)),
  });
  return { checkMutation, updateMutation, deleteMutation };
}

export function useMemberMutations(id: number) {
  const queryClient = useQueryClient();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregations });
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregation(id) });
  };
  const checkMutation = useMutation({
    mutationFn: (member: AggregationMember) => api.checkMcpAggregationServer(id, member.id),
    onSuccess: (data) => {
      notifyMemberCheck(data);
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
      invalidate();
    },
    onError: (error) => toast.error('删除成员失败', errorMessage(error)),
  });
  return { checkMutation, updateMutation, deleteMutation };
}
