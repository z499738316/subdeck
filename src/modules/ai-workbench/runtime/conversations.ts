/*
 * 会话 / 消息 / 角色数据访问（从 store.ts 拆出，满足文件行数上限）。
 * 语义与安全口径同 store.ts：删除会话保留元数据行、消息随会话级联。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { CAPABILITY_SOURCES } from '../declaration-constants.js';
import { isReadonlyListTool } from '../tools/schemas.js';

type SqlRow = Record<string, unknown>;

export interface MessageRow {
  id: number;
  conversation_id: number;
  run_id: number | null;
  role: string;
  content: string;
  meta: string | null;
  interrupted: number;
  created_at: number;
}

export function insertMessage(
  db: PlatformDatabase,
  input: {
    conversationId: number;
    runId: number | null;
    role: 'user' | 'assistant' | 'clarification' | 'system_note';
    content: string;
    meta?: string | null;
    interrupted?: boolean;
    now: number;
  },
): number {
  const info = db
    .prepare(
      'INSERT INTO ai_workbench_messages (conversation_id, run_id, role, content, meta, interrupted, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      input.conversationId,
      input.runId,
      input.role,
      input.content,
      input.meta ?? null,
      input.interrupted ? 1 : 0,
      input.now,
    );
  db.prepare('UPDATE ai_workbench_conversations SET last_message_at = ? WHERE id = ?').run(
    input.now,
    input.conversationId,
  );
  return Number(info.lastInsertRowid);
}

export function listMessages(db: PlatformDatabase, conversationId: number): MessageRow[] {
  const rows = db
    .prepare(
      'SELECT id, conversation_id, run_id, role, content, meta, interrupted, created_at FROM ai_workbench_messages WHERE conversation_id = ? ORDER BY id',
    )
    .all(conversationId) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    id: Number(row.id),
    conversation_id: Number(row.conversation_id),
    run_id: row.run_id === null ? null : Number(row.run_id),
    role: String(row.role),
    content: String(row.content),
    meta: row.meta === null || row.meta === undefined ? null : String(row.meta),
    interrupted: Number(row.interrupted),
    created_at: Number(row.created_at),
  }));
}

export function getConversation(db: PlatformDatabase, conversationId: number): SqlRow | undefined {
  return db
    .prepare('SELECT * FROM ai_workbench_conversations WHERE id = ? AND deleted_at IS NULL')
    .get(conversationId) as SqlRow | undefined;
}

export function insertConversation(db: PlatformDatabase, title: string, now: number): number {
  const info = db
    .prepare(
      'INSERT INTO ai_workbench_conversations (title, created_at, updated_at, last_message_at) VALUES (?, ?, ?, ?)',
    )
    .run(title, now, now, now);
  return Number(info.lastInsertRowid);
}

export function listConversations(db: PlatformDatabase, limit: number): SqlRow[] {
  return db
    .prepare(
      'SELECT id, title, status, created_at, updated_at, last_message_at FROM ai_workbench_conversations WHERE deleted_at IS NULL ORDER BY last_message_at DESC LIMIT ?',
    )
    .all(limit) as SqlRow[];
}

export function listRuns(db: PlatformDatabase, limit: number): SqlRow[] {
  return db
    .prepare(
      `SELECT id, conversation_id, agent_id, agent_reason, status, title, model, error,
              tokens_in, tokens_out, cost, rounds, tool_calls, started_by, started_at, finished_at, created_at
       FROM ai_workbench_runs ORDER BY id DESC LIMIT ?`,
    )
    .all(limit) as SqlRow[];
}

export type CapabilityRow = {
  tool_name: string;
  operation_id: string;
  method: string;
  path: string;
  description: string;
  input_schema: string;
  risk: string;
  elevated: number;
  enabled: number;
  stale: number;
  schema_hash: string;
  role_visibility: string;
  source: string;
  description_override?: string | null;
};

/** 角色可见性（批次 3 HR1）：数组里的名字精确匹配；解析失败 / 非数组 / 空数组 = 全部角色可见。 */
export function parseRoleVisibility(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value ?? '[]')) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0);
  } catch {
    return [];
  }
}

/** 角色可见性过滤（空即全部角色可见）：不在清单内则不可见。 */
export function isVisibleToAgent(capability: CapabilityRow, agentName: string): boolean {
  const visible = parseRoleVisibility(capability.role_visibility);
  return visible.length === 0 || visible.includes(agentName);
}

/**
 * 某角色可见的能力行（批次 3，T12-05 / 助理裁决 1）：
 * - 只读：能力行 ∩ 角色工具策略 ∩ 角色可见性（空即全部角色）；
 * - 写 / 删除：显式允许清单——仅当 role_visibility 非空且包含该角色时可见（默认无角色可达），
 *   不受只读角色策略约束（写能力只由能力覆盖入口显式开启并指定可达角色）。
 */
export function selectAgentCapabilities(
  db: PlatformDatabase,
  agentName: string,
  policy: readonly string[],
): CapabilityRow[] {
  // source 维度按允许集合放宽（N1 / T1-03）：非路由写提案工具（'tool'）与路由声明同治理；
  // 只读行的可见性筛选仍只认 'route'（非路由只读行不可进只读链）。
  const rows = db
    .prepare(
      `SELECT tool_name, operation_id, method, path, description, description_override, input_schema,
              risk, elevated, enabled, stale, schema_hash, role_visibility, source
         FROM ai_workbench_capabilities
        WHERE enabled = 1 AND stale = 0 AND source IN (${CAPABILITY_SOURCES.map(() => '?').join(', ')})`,
    )
    .all(...CAPABILITY_SOURCES) as CapabilityRow[];
  const policySet = new Set(policy);
  return rows.filter((row) => {
    const visible = parseRoleVisibility(row.role_visibility);
    if (row.risk === 'read') {
      // M-6 终审修复：list_triggers 非路由只读特例同样进角色清单——只读语义判定
      // 放行 PUT 伪方法与 'tool' 来源；角色策略与可见性维度照旧（启用 + 指定角色
      // 后出现在该角色清单、未指定角色或策略不含则不可见）。
      const readonlyToolRow = isReadonlyListTool(row.tool_name, row.risk, row.source);
      if (!readonlyToolRow && row.method !== 'GET') return false;
      // 只读链保持只认路由声明（T1-03-3）；非路由只读特例是唯一例外。
      if (!readonlyToolRow && String(row.source) !== 'route') return false;
      if (!policySet.has(String(row.tool_name))) return false;
      return visible.length === 0 || visible.includes(agentName);
    }
    if (row.risk !== 'write' && row.risk !== 'delete') return false;
    return visible.length > 0 && visible.includes(agentName);
  });
}

/** 分发白名单查询（T7-04 / M5）：严格相等 + enabled=1 + stale=0 + risk=read + method=GET。 */
export function getDispatchableCapability(
  db: PlatformDatabase,
  toolName: string,
): CapabilityRow | undefined {
  const row = db
    .prepare(
      `SELECT tool_name, operation_id, method, path, description, input_schema, risk, elevated,
              enabled, stale, schema_hash, role_visibility, source
         FROM ai_workbench_capabilities WHERE tool_name = ?`,
    )
    .get(toolName) as CapabilityRow | undefined;
  if (!row) return undefined;
  if (row.tool_name !== toolName) return undefined;
  if (row.enabled !== 1 || row.stale !== 0) return undefined;
  // M-6 终审修复：list_triggers 非路由只读特例可分发（PUT 伪方法 + 'tool' 来源放行）；
  // 其余只读行照旧只认 GET + route（T1-03-3）。
  if (!isReadonlyListTool(row.tool_name, row.risk, row.source)) {
    if (row.risk !== 'read' || row.method !== 'GET') return undefined;
    if (String(row.source) !== 'route') return undefined;
  }
  return row;
}

export function getAgent(db: PlatformDatabase, agentId: number): SqlRow | undefined {
  return db
    .prepare('SELECT * FROM ai_workbench_agents WHERE id = ? AND enabled = 1')
    .get(agentId) as SqlRow | undefined;
}

export function listAgents(db: PlatformDatabase): SqlRow[] {
  return db
    .prepare('SELECT * FROM ai_workbench_agents WHERE enabled = 1 ORDER BY id')
    .all() as SqlRow[];
}
