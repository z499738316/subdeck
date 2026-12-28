/*
 * 工作台查询与上下文装配（Phase 1 批次 3，从 service.ts 拆出满足行数上限）。
 */
import type { PlatformDatabase } from '../../types/db.js';
import type { AiWorkbenchPort, AiWorkbenchServiceDeps } from './service.js';

import { createRunSlots } from './runtime/slots.js';
import { TITLE_MAX_CHARS } from './runtime/constants.js';
import { sanitizeString } from '../../shared/version-redaction.js';
import { createEventBus, formatEventFrame, type EventFrame } from './runtime/event-bus.js';
import {
  getConversation,
  insertConversation,
  listAgents,
  listMessages,
} from './runtime/conversations.js';
import { createWorkbenchUsageRecorder } from '../ai-gateway/usage/workbench-usage.js';
import type { RuntimeContext } from './runtime/types.js';
import {
  getRun,
  listRunEvents,
  listToolCallEvents,
  maxEventSeq,
  type RunRow,
} from './runtime/store.js';
import { parseToolPolicy, resolveBudget } from './runtime/agents.js';
interface Page<T> {
  data: T[];
  nextCursor: number | null;
}

interface ToolCallView {
  seq: number;
  at: number;
  call: number;
  tool: string;
  ok: boolean;
  failure: string | null;
  hint: string | null;
  summary: unknown;
  durationMs: number;
  source: string;
}

function toolCallView(frame: EventFrame): ToolCallView {
  const data = (frame.data ?? {}) as Record<string, unknown>;
  return {
    seq: frame.seq,
    at: frame.at,
    call: Number(data.call ?? 0),
    tool: String(data.tool ?? ''),
    ok: data.ok === true,
    failure: data.failure ? String(data.failure) : null,
    hint: data.hint ? String(data.hint) : null,
    summary: data.summary ?? null,
    durationMs: Number(data.durationMs ?? 0),
    source: String(data.source ?? ''),
  };
}
/** 运行投递汇总（批次 3，02-ui §16.2-3）：按 run_id 聚合投递记录三态计数。 */
function deliverySummariesOf(
  db: PlatformDatabase,
  runIds: number[],
): Map<number, { total: number; failed: number; skipped: number }> {
  const summaries = new Map<number, { total: number; failed: number; skipped: number }>();
  if (runIds.length === 0) return summaries;
  const placeholders = runIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT run_id,
              COUNT(*) AS total,
              SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
              SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) AS skipped
         FROM ai_trigger_delivery_records
        WHERE run_id IN (${placeholders})
        GROUP BY run_id`,
    )
    .all(...runIds) as Array<{ run_id: number; total: number; failed: number; skipped: number }>;
  for (const row of rows) {
    summaries.set(Number(row.run_id), {
      total: Number(row.total ?? 0),
      failed: Number(row.failed ?? 0),
      skipped: Number(row.skipped ?? 0),
    });
  }
  return summaries;
}

function listRunViews(
  db: PlatformDatabase,
  input: {
    conversationId?: number;
    status?: string;
    triggerId?: number;
    limit: number;
    cursor?: number;
  },
): Page<RunView> {
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (input.conversationId !== undefined) {
    where.push('r.conversation_id = ?');
    params.push(input.conversationId);
  }
  if (input.status) {
    where.push('r.status = ?');
    params.push(input.status);
  }
  // 批次 3（R3 / Q8）：按触发器编号筛选（可选，不传行为不变）；参数化 SQL。
  if (input.triggerId !== undefined) {
    where.push('r.trigger_id = ?');
    params.push(input.triggerId);
  }
  if (input.cursor !== undefined) {
    where.push('r.id < ?');
    params.push(input.cursor);
  }
  const rows = db
    .prepare(
      `SELECT ${RUN_LIST_COLUMNS} WHERE ${where.join(' AND ') || '1 = 1'} ORDER BY r.id DESC LIMIT ?`,
    )
    .all(...params, input.limit + 1) as unknown as RunJoin[];
  const ids = rows.slice(0, input.limit).map((row) => row.id);
  const deliveries = deliverySummariesOf(db, ids);
  return {
    data: rows.slice(0, input.limit).map((row) => ({
      ...runView(row),
      delivery: deliveries.get(row.id) ?? null,
    })),
    nextCursor: rows.length > input.limit ? rows[input.limit - 1].id : null,
  };
}
function listConversationViews(
  db: PlatformDatabase,
  input: { limit: number; cursor?: number },
): Page<ConversationView> {
  const rows = db
    .prepare(
      `SELECT id, title, status, created_at, updated_at, last_message_at FROM ai_workbench_conversations
        WHERE deleted_at IS NULL AND (? IS NULL OR id < ?) ORDER BY id DESC LIMIT ?`,
    )
    .all(input.cursor ?? null, input.cursor ?? null, input.limit + 1) as Array<
    Record<string, unknown>
  >;
  return {
    data: rows.slice(0, input.limit).map(conversationView),
    nextCursor: rows.length > input.limit ? Number(rows[input.limit - 1].id) : null,
  };
}
export const RUN_LIST_COLUMNS =
  'r.*, a.name AS agent_name FROM ai_workbench_runs r LEFT JOIN ai_workbench_agents a ON a.id = r.agent_id';
export type RunJoin = RunRow & { agent_name: string };

import {
  agentView,
  conversationView,
  messageView,
  runDetailView,
  runView,
  type AgentView,
  type ConversationView,
  type RunDetail,
  type RunView,
} from './runtime/views.js';

/** 角色与名单查询：能力/运行时共享 ai_workbench_agents 权威来源。 */
function buildAgentQueries(db: PlatformDatabase) {
  return {
    listAgents(): AgentView[] {
      return (listAgents(db) as Array<Record<string, unknown>>).map((row) =>
        agentView(
          row,
          parseToolPolicy(row.tool_policy),
          resolveBudget(String(row.budget_policy ?? '{}')),
        ),
      );
    },
    /**
     * 角色名单（批次 4 R1/S3）：能力开关 roleVisibility 与角色预算的选择来源。
     * 权威来源 = ai_workbench_agents（迁移 017 预置内置六角色，运行时 resolveAgent
     * 也按本表匹配）；只回启用角色的名字，不含 system_prompt / 策略 / 预算。
     */
    listRoles(): Array<{ name: string }> {
      const rows = db
        .prepare('SELECT name FROM ai_workbench_agents WHERE enabled = 1 ORDER BY id')
        .all() as Array<{ name: unknown }>;
      return rows.map((row) => ({ name: String(row.name ?? '') }));
    },
  };
}

/** 会话查询：创建（标题清洗截断）/ 分页列表 / 详情（含消息）。 */
function buildConversationQueries(db: PlatformDatabase, now: () => number) {
  return {
    createConversation(input: { title?: string }): ConversationView {
      const title = sanitizeString(input.title ?? '新对话').slice(0, TITLE_MAX_CHARS) || '新对话';
      const row = db
        .prepare('SELECT * FROM ai_workbench_conversations WHERE id = ?')
        .get(insertConversation(db, title, now()));
      return conversationView(row as Record<string, unknown>);
    },
    listConversations: (input: { limit: number; cursor?: number }) =>
      listConversationViews(db, input),
    getConversation(id: number) {
      const row = getConversation(db, id);
      return row
        ? { conversation: conversationView(row), messages: listMessages(db, id).map(messageView) }
        : undefined;
    },
  };
}

/** 运行查询：分页列表 / 详情 / 事件回放 / 工具调用明细。 */
function buildRunQueries(db: PlatformDatabase) {
  return {
    listRuns: (input: Parameters<AiWorkbenchPort['listRuns']>[0]) => listRunViews(db, input),
    getRun(id: number): RunDetail | undefined {
      const row = db.prepare(`SELECT ${RUN_LIST_COLUMNS} WHERE r.id = ?`).get(id) as unknown as
        RunJoin | undefined;
      if (!row) return undefined;
      const deliveries = deliverySummariesOf(db, [row.id]);
      return { ...runDetailView(row), delivery: deliveries.get(row.id) ?? null };
    },
    listRunEvents(id: number, afterSeq: number) {
      const run = getRun(db, id);
      return run
        ? {
            maxSeq: maxEventSeq(db, id),
            events: listRunEvents(db, id, afterSeq).map(formatEventFrame),
          }
        : undefined;
    },
    listToolCalls(
      id: number,
      input: { cursor: number; limit: number },
    ): Page<ToolCallView> | undefined {
      if (!getRun(db, id)) return undefined;
      const rows = listToolCallEvents(db, id, input.cursor, input.limit + 1);
      return {
        data: rows.slice(0, input.limit).map((row) => toolCallView(formatEventFrame(row))),
        nextCursor: rows.length > input.limit ? rows[input.limit - 1].seq : null,
      };
    },
  };
}

export function buildQueries(
  deps: AiWorkbenchServiceDeps,
  db: PlatformDatabase,
  now: () => number,
) {
  return {
    ...buildAgentQueries(db),
    ...buildConversationQueries(db, now),
    ...buildRunQueries(db),
  };
}

export function buildContext(deps: AiWorkbenchServiceDeps): RuntimeContext {
  const now = deps.now ?? Date.now;
  return {
    db: deps.db,
    audit: deps.audit,
    readAiConfig: deps.readAiConfig,
    callTool: deps.callTool,
    fetchImpl: deps.fetchImpl,
    recordUsage: createWorkbenchUsageRecorder(deps.db, now),
    // 批次 4 T19-01/02：SSE 心跳会话复核注入缝（组合根绑定 auth 层只读查询）；未注入则不复核。
    bus: createEventBus(deps.db, deps.sessionCheck),
    slots: createRunSlots(),
    now,
    warn: deps.warn ?? (() => {}),
  };
}
