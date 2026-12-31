/*
 * 写工具端口装配（Phase 1 批次 3）：把「创建提案草稿」作为写工具的唯一入口暴露给分发器。
 * 执行入口只存在于审批端点（T11-01-1：写工具执行器拿不到任何迁移函数）。
 */
import { createProposalDraft, type ProposalExecutorDeps } from '../proposals/executors.js';
import { createPlanDraft } from '../plans/plan-create.js';
import type { WriteToolPort } from './dispatcher.js';

export function createWriteToolPort(executor: ProposalExecutorDeps): WriteToolPort {
  return {
    createProposal: async (input) => {
      if (input.toolName === 'propose_plan') {
        return createPlanDraft(executor, {
          toolName: input.toolName,
          capability: {
            risk: 'write',
            elevated: 1,
            schema_hash: input.capability.schema_hash,
            method: input.capability.method,
            path: input.capability.path,
            operation_id: input.capability.operation_id,
          },
          args: input.args,
          runContext: input.runContext,
          origin: input.origin,
          allowedTools: input.allowedTools,
        });
      }
      return createProposalDraft(executor, {
        toolName: input.toolName,
        capability: {
          risk: input.capability.risk,
          elevated: input.capability.elevated,
          schema_hash: input.capability.schema_hash,
          method: input.capability.method,
          path: input.capability.path,
          operation_id: input.capability.operation_id,
        },
        args: input.args,
        runContext: input.runContext,
        origin: input.origin,
        allowedTools: input.allowedTools,
      });
    },
  };
}
