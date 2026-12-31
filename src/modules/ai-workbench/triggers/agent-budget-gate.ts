/*
 * 触发器路径角色预算闸门（Phase 4 批 4，06-decision-02 四）：
 * - 位于占用触发器并发名额之前；命中返回 agent_budget_exceeded 使调度器按既有机制回滚；
 * - 只读 budget_policy；查询 / 审计异常按未命中处理并 warn（不抛未处理异常）；
 * - 审计按 (agentId, period, periodKey) 每进程至多 1 条（复用 ai.run.budget_exceeded）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import {
  evaluateAgentBudget,
  markTriggerBudgetAudit,
  writeAgentBudgetAudit,
  type AgentBudgetAuditWriter,
} from '../runtime/agent-budget.js';

export interface TriggerBudgetGateDeps {
  db: PlatformDatabase;
  clock: () => number;
  audit?: { write(entry: Record<string, unknown>): unknown };
  warn: (message: string, fields?: Record<string, unknown>) => void;
}

export function checkTriggerAgentBudget(
  deps: TriggerBudgetGateDeps,
  agentId: number,
  triggerId: number,
): 'agent_budget_exceeded' | null {
  try {
    const row = deps.db
      .prepare('SELECT budget_policy FROM ai_workbench_agents WHERE id = ?')
      .get(agentId) as { budget_policy?: unknown } | undefined;
    if (!row) return null;
    const now = deps.clock();
    const block = evaluateAgentBudget(deps.db, agentId, row.budget_policy, now);
    if (!block) return null;
    if (markTriggerBudgetAudit(agentId, block.period, now)) {
      writeAgentBudgetAudit(
        deps.audit as AgentBudgetAuditWriter | undefined,
        {
          agentId,
          ...block,
          source: 'trigger',
          username: 'system',
        },
        deps.warn,
      );
    }
    return 'agent_budget_exceeded';
  } catch {
    deps.warn('角色预算闸门检查异常（已按未命中处理）', { triggerId, agentId });
    return null;
  }
}
