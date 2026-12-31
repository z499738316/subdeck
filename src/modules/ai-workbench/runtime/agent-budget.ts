/*
 * 角色日 / 月用量预算（Phase 4 批 4，06-decision-02 四）：
 * - 存储：ai_workbench_agents.budget_policy 的可选 dailyTokens / monthlyTokens（0..1e9
 *   整数，0 合法）；缺省 / null / 非法值 = 未配置（不限制，fail-open）；
 * - 判定：运行发起前读取当前北京时间日 / 月周期 workbench 计数（tokens_in + tokens_out）；
 *   未配置时不查询计数表（零额外查询）；日、月任一 used >= limit 即拒绝，日周期优先；
 * - 不受全局网关执行开关 ai_budget_enforcement 影响（运行准入控制）；
 * - 审计复用 ai.run.budget_exceeded（stage:'launch'），触发器路径按
 *   (agentId, period, periodKey) 每进程至多 1 条（进程内 Map，不新增表）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { budgetPeriodRange } from '../../../shared/ai/budget-config.js';
import { isPlainObject } from '../../../shared/object.js';
import type { StartRunResult } from './types.js';

export const AGENT_BUDGET_TOKEN_MAX = 1_000_000_000;

export interface AgentBudgetLimits {
  dailyTokens: number | null;
  monthlyTokens: number | null;
  raw: Record<string, unknown> | null;
}

export interface AgentBudgetExceeded {
  period: 'day' | 'month';
  limit: number;
  used: number;
  resetAt: string;
}

export interface AgentBudgetAuditInput extends AgentBudgetExceeded {
  agentId: number;
  source: 'conversation' | 'trigger';
  username: string;
  ip?: string;
  requestId?: string;
}

export interface AgentBudgetAuditWriter {
  write(entry: {
    action: string;
    targetType: string;
    targetId?: number | null;
    targetName?: string;
    detail?: Record<string, unknown>;
    username?: string;
    ip?: string;
    requestId?: string;
  }): unknown;
}

export function normalizeAgentLimit(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return null;
  if (value < 0 || value > AGENT_BUDGET_TOKEN_MAX) return null;
  return value;
}

function rawPolicyObject(policyJson: unknown): Record<string, unknown> | null {
  if (isPlainObject(policyJson)) return policyJson;
  if (typeof policyJson !== 'string' || !policyJson.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(policyJson);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function parseAgentBudgetPolicy(policyJson: unknown): AgentBudgetLimits {
  const raw = rawPolicyObject(policyJson);
  if (!raw) return { dailyTokens: null, monthlyTokens: null, raw: null };
  return {
    dailyTokens: normalizeAgentLimit(raw.dailyTokens),
    monthlyTokens: normalizeAgentLimit(raw.monthlyTokens),
    raw,
  };
}

export function evaluateAgentBudgetLimits(
  limits: Pick<AgentBudgetLimits, 'dailyTokens' | 'monthlyTokens'>,
  usage: { dayUsed: number; monthUsed: number },
  now: number,
): AgentBudgetExceeded | null {
  if (limits.dailyTokens !== null) {
    const day = budgetPeriodRange('day', now);
    if (usage.dayUsed >= limits.dailyTokens) {
      return {
        period: 'day',
        limit: limits.dailyTokens,
        used: usage.dayUsed,
        resetAt: new Date(day.resetAtMs).toISOString(),
      };
    }
  }
  if (limits.monthlyTokens !== null) {
    const month = budgetPeriodRange('month', now);
    if (usage.monthUsed >= limits.monthlyTokens) {
      return {
        period: 'month',
        limit: limits.monthlyTokens,
        used: usage.monthUsed,
        resetAt: new Date(month.resetAtMs).toISOString(),
      };
    }
  }
  return null;
}

interface UsageRow {
  period_type?: unknown;
  tokens?: unknown;
}

export function readAgentBudgetUsage(
  db: PlatformDatabase,
  agentId: number,
  now: number,
): { dayUsed: number; monthUsed: number } {
  const day = budgetPeriodRange('day', now);
  const month = budgetPeriodRange('month', now);
  const rows = db
    .prepare(
      `SELECT period_type, SUM(tokens_in + tokens_out) AS tokens
         FROM ai_usage_counters
        WHERE scope_type = 'workbench' AND scope_id = ?
          AND period_type IN ('day', 'month')
          AND ((period_type = 'day' AND period_key = ?)
            OR (period_type = 'month' AND period_key = ?))
        GROUP BY period_type`,
    )
    .all(agentId, day.key, month.key) as UsageRow[];
  let dayUsed = 0;
  let monthUsed = 0;
  for (const row of rows) {
    const tokens = Number(row.tokens);
    const value = Number.isFinite(tokens) && tokens > 0 ? tokens : 0;
    if (row.period_type === 'day') dayUsed = value;
    else if (row.period_type === 'month') monthUsed = value;
  }
  return { dayUsed, monthUsed };
}

/** 未配置（两键均非合法整数，含 0 视为合法）时不查询计数表。 */
export function evaluateAgentBudget(
  db: PlatformDatabase,
  agentId: number,
  policyJson: unknown,
  now: number,
): AgentBudgetExceeded | null {
  const limits = parseAgentBudgetPolicy(policyJson);
  if (limits.dailyTokens === null && limits.monthlyTokens === null) return null;
  return evaluateAgentBudgetLimits(limits, readAgentBudgetUsage(db, agentId, now), now);
}

export function writeAgentBudgetAudit(
  audit: AgentBudgetAuditWriter | undefined,
  input: AgentBudgetAuditInput,
  warn: (message: string, fields?: Record<string, unknown>) => void,
): boolean {
  if (!audit) return true;
  try {
    audit.write({
      action: 'ai.run.budget_exceeded',
      targetType: 'ai_agent',
      targetId: input.agentId,
      targetName: `角色 #${input.agentId}`,
      detail: {
        stage: 'launch',
        agentId: input.agentId,
        period: input.period,
        limit: input.limit,
        used: input.used,
        source: input.source,
      },
      username: input.username,
      ...(input.ip !== undefined ? { ip: input.ip } : {}),
      ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
    });
    return true;
  } catch {
    warn('ai.run.budget_exceeded 审计写入失败', {
      agentId: input.agentId,
      period: input.period,
    });
    return false;
  }
}

const triggerAuditSeen = new Map<string, number>();

/** 触发器路径预算拒绝审计限频：每 (agentId, period, periodKey) 进程内至多 1 条。 */
export function markTriggerBudgetAudit(
  agentId: number,
  period: 'day' | 'month',
  now: number,
): boolean {
  const key = `${agentId}:${period}:${budgetPeriodRange(period, now).key}`;
  if (triggerAuditSeen.has(key)) return false;
  triggerAuditSeen.set(key, now);
  if (triggerAuditSeen.size > 500) {
    const oldest = triggerAuditSeen.keys().next().value;
    if (oldest !== undefined) triggerAuditSeen.delete(oldest);
  }
  return true;
}

export function resetTriggerBudgetAuditState(): void {
  triggerAuditSeen.clear();
}

export interface ConversationBudgetCheck {
  db: PlatformDatabase;
  audit?: AgentBudgetAuditWriter;
  warn: (message: string, fields?: Record<string, unknown>) => void;
  now: number;
  agentId: number;
  budgetPolicy: unknown;
  request: { username: string; ip?: string; requestId?: string };
}

/** 会话路径发起前预算判定：命中即写审计并返回拒绝结果；未配置时零查询返回 null。 */
export function checkConversationAgentBudget(
  input: ConversationBudgetCheck,
): StartRunResult | null {
  const block = evaluateAgentBudget(input.db, input.agentId, input.budgetPolicy, input.now);
  if (!block) return null;
  writeAgentBudgetAudit(
    input.audit,
    {
      agentId: input.agentId,
      ...block,
      source: 'conversation',
      username: input.request.username,
      ...(input.request.ip !== undefined ? { ip: input.request.ip } : {}),
      ...(input.request.requestId !== undefined ? { requestId: input.request.requestId } : {}),
    },
    input.warn,
  );
  return { error: 'agent_budget_exceeded', budget: block };
}
