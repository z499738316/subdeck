/*
 * 运行时 → 接口视图投影（Phase 1 批次 2）：显式字段集合，不含覆盖列、schema_hash、
 * usage_json 明细等内部列；状态文字取 02-ui §3.3（AC-03-6）。
 */
import type { BudgetSnapshot } from './constants.js';
import type { RunRow } from './store.js';
import type { MessageRow } from './conversations.js';

export const RUN_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  running: '进行中',
  completed: '完成',
  failed: '失败',
  aborted: '中止',
  budget_exceeded: '预算超限',
});

type SqlRow = Record<string, unknown>;

export interface ConversationView {
  id: number;
  title: string;
  status: string;
  createdAt: number;
  updatedAt: number;
  lastMessageAt: number;
}

export function conversationView(row: SqlRow): ConversationView {
  return {
    id: Number(row.id),
    title: String(row.title ?? ''),
    status: String(row.status ?? 'active'),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    lastMessageAt: Number(row.last_message_at),
  };
}

export interface MessageView {
  id: number;
  runId: number | null;
  role: string;
  content: string;
  meta: unknown;
  interrupted: boolean;
  createdAt: number;
}

function parseMeta(meta: string | null): unknown {
  if (!meta) return null;
  try {
    return JSON.parse(meta) as unknown;
  } catch {
    return null;
  }
}

export function messageView(row: MessageRow): MessageView {
  return {
    id: row.id,
    runId: row.run_id,
    role: row.role,
    content: row.content,
    meta: parseMeta(row.meta),
    interrupted: row.interrupted === 1,
    createdAt: row.created_at,
  };
}

export interface AgentView {
  id: number;
  name: string;
  builtin: boolean;
  modelOverride: string | null;
  toolPolicy: string[];
  budgetPolicy: BudgetSnapshot;
  enabled: boolean;
}

export function agentView(row: SqlRow, toolPolicy: string[], budget: BudgetSnapshot): AgentView {
  return {
    id: Number(row.id),
    name: String(row.name ?? ''),
    builtin: Number(row.builtin) === 1,
    modelOverride:
      row.model_override === null || row.model_override === undefined
        ? null
        : String(row.model_override),
    toolPolicy,
    budgetPolicy: budget,
    enabled: Number(row.enabled) === 1,
  };
}

export interface RunView {
  id: number;
  conversationId: number | null;
  /** 触发器编号（来源为触发器时非空；向后兼容的契约扩展，Phase 2 批 2）。 */
  triggerId?: number | null;
  /** 触发器类型冗余列（批次 3 进契约；触发器被删后仍在）。 */
  triggerType?: string | null;
  /** 投递汇总（批次 3；按运行聚合投递记录，无记录 null）。 */
  delivery?: { total: number; failed: number; skipped: number } | null;
  source: string;
  agent: { id: number | null; name: string; reason: string };
  status: string;
  statusLabel: string;
  title: string;
  model: string;
  error: string | null;
  interrupted: boolean;
  summary: unknown;
  budgetUsage: unknown;
  usage: {
    model: string;
    inputTokens: number;
    outputTokens: number;
    cost: number;
    rounds: number;
    toolCalls: number;
  };
  eventCursor: number;
  startedBy: string;
  startedAt: number | null;
  finishedAt: number | null;
  createdAt: number;
}

export interface RunDetail extends RunView {
  input: string;
  diagnosis: unknown;
}

function parseJson(text: string | null | undefined): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export function runView(row: RunRow & { agent_name?: unknown }): RunView {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    triggerId: row.trigger_id ?? null,
    triggerType: row.trigger_type ?? null,
    // 投递汇总默认 null（无投递记录）；列表 / 详情查询批量聚合后覆盖（批次 3）。
    delivery: null,
    source: row.source === 'trigger' ? 'trigger' : 'conversation',
    agent: { id: row.agent_id, name: String(row.agent_name ?? ''), reason: row.agent_reason },
    status: row.status,
    statusLabel: RUN_STATUS_LABELS[row.status] ?? row.status,
    title: row.title,
    model: row.model,
    error: row.error,
    interrupted: row.interrupted === 1,
    summary: parseJson(row.summary_json),
    budgetUsage: parseJson(row.budget_usage),
    usage: {
      model: row.model,
      inputTokens: row.tokens_in,
      outputTokens: row.tokens_out,
      cost: row.cost,
      rounds: row.rounds,
      toolCalls: row.tool_calls,
    },
    eventCursor: row.event_cursor,
    startedBy: row.started_by,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    createdAt: row.created_at,
  };
}

export function runDetailView(row: RunRow & { agent_name?: unknown }): RunDetail {
  return { ...runView(row), input: row.input, diagnosis: parseJson(row.diagnosis_json) };
}
