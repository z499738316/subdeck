/*
 * 运行时数据访问层（Phase 1 批次 2）：
 * - 事件表 INSERT 全仓恰一处（本文件 appendRunEvent），写入即脱敏 + 单行 JSON 序列化（T9-03 / T6-06）；
 * - Run 状态迁移一律条件更新（WHERE status='running'），终态审计与部分结果只在影响行数为 1 时写（T8-02）；
 * - 终态事件（run.status + run.done）由 emitTerminalEvents 单点追加，实时与回放同源。
 * 启动收敛与删除会话见 maintenance.ts。所有语句参数化；不打印任何正文。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { hasSensitiveResidue, sanitizeValue } from '../../../shared/version-redaction.js';
import { RUN_STATUSES, type EventType, type RunStatus } from './constants.js';

/** 结构化脱敏 + 敏感残留复扫；有残留返回 undefined（失败关闭由调用方处理）。 */
export function sanitizeJsonPayload(value: unknown): string | undefined {
  const clean = sanitizeValue(value);
  const text = JSON.stringify(clean);
  if (hasSensitiveResidue(text)) return undefined;
  return text;
}

export interface RunEventRow {
  seq: number;
  type: EventType;
  payload: string;
  createdAt: number;
}

/** 事件写入单点：脱敏 → 失败关闭 → 单行 JSON 序列化 → INSERT。写入失败向上抛。 */
export function appendRunEvent(
  db: PlatformDatabase,
  runId: number,
  seq: number,
  type: EventType,
  payload: unknown,
  now: number,
): { payload: string } {
  const serialized = sanitizeJsonPayload(payload);
  if (serialized === undefined) {
    throw new Error(`事件脱敏后仍有敏感残留（run ${runId} seq ${seq}），失败关闭`);
  }
  db.prepare(
    'INSERT INTO ai_workbench_run_events (run_id, seq, type, payload, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run(runId, seq, type, serialized, now);
  return { payload: serialized };
}

export function listRunEvents(
  db: PlatformDatabase,
  runId: number,
  afterSeq: number,
): RunEventRow[] {
  const rows = db
    .prepare(
      'SELECT seq, type, payload, created_at FROM ai_workbench_run_events WHERE run_id = ? AND seq > ? ORDER BY seq',
    )
    .all(runId, afterSeq) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    seq: Number(row.seq),
    type: String(row.type) as EventType,
    payload: String(row.payload),
    createdAt: Number(row.created_at),
  }));
}

/** 工具调用分批读取：只取 tool.call.finished（与事件流同源的已脱敏存储）。 */
export function listToolCallEvents(
  db: PlatformDatabase,
  runId: number,
  afterSeq: number,
  limit: number,
): RunEventRow[] {
  const rows = db
    .prepare(
      `SELECT seq, type, payload, created_at FROM ai_workbench_run_events
        WHERE run_id = ? AND seq > ? AND type = 'tool.call.finished' ORDER BY seq LIMIT ?`,
    )
    .all(runId, afterSeq, limit) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    seq: Number(row.seq),
    type: String(row.type) as EventType,
    payload: String(row.payload),
    createdAt: Number(row.created_at),
  }));
}

export function maxEventSeq(db: PlatformDatabase, runId: number): number {
  const row = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS max FROM ai_workbench_run_events WHERE run_id = ?')
    .get(runId) as { max: number };
  return Number(row.max);
}

export function countRunningRuns(db: PlatformDatabase): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM ai_workbench_runs WHERE status = 'running'")
    .get() as { n: number };
  return Number(row.n);
}

export interface RunRow {
  id: number;
  conversation_id: number | null;
  source: string;
  trigger_id?: number | null;
  trigger_type?: string | null;
  agent_id: number | null;
  agent_reason: string;
  status: RunStatus;
  input: string;
  title: string;
  model: string;
  error: string | null;
  budget_usage: string;
  tokens_in: number;
  tokens_out: number;
  cost: number;
  rounds: number;
  tool_calls: number;
  event_cursor: number;
  interrupted: number;
  summary_json: string;
  diagnosis_json: string | null;
  usage_json: string;
  started_by: string;
  started_at: number | null;
  finished_at: number | null;
  created_at: number;
}

export function getRun(db: PlatformDatabase, runId: number): RunRow | undefined {
  return db.prepare('SELECT * FROM ai_workbench_runs WHERE id = ?').get(runId) as
    RunRow | undefined;
}

export function getRunningRunByConversation(
  db: PlatformDatabase,
  conversationId: number,
): RunRow | undefined {
  return db
    .prepare("SELECT * FROM ai_workbench_runs WHERE conversation_id = ? AND status = 'running'")
    .get(conversationId) as RunRow | undefined;
}

export interface StartRunInput {
  conversationId: number;
  agentId: number;
  agentReason: 'auto' | 'specified';
  input: string;
  title: string;
  model: string;
  startedBy: string;
  now: number;
}

/** 创建运行行（状态 running）；会话内串行由部分唯一索引兜底，违反返回 undefined。 */
export function insertRunningRun(db: PlatformDatabase, input: StartRunInput): RunRow | undefined {
  const info = db
    .prepare(
      `INSERT INTO ai_workbench_runs
         (conversation_id, source, agent_id, agent_reason, status, input, title, model,
          started_by, started_at, created_at)
       VALUES (?, 'conversation', ?, ?, 'running', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.conversationId,
      input.agentId,
      input.agentReason,
      input.input,
      input.title,
      input.model,
      input.startedBy,
      input.now,
      input.now,
    );
  return getRun(db, Number(info.lastInsertRowid));
}

/**
 * 触发器来源运行插入（Phase 2 批 2，T-R-01：与会话路径并列的独立写入点，受静态断言锁定；
 * 无会话、无消息表写入、标题固定句式、发起者记系统；source 字面量 'trigger'）。
 */
export function insertTriggerRun(
  db: PlatformDatabase,
  input: {
    triggerId: number;
    triggerType: string;
    input: string;
    title: string;
    model: string;
    agentId: number | null;
    /** 角色来源如实写入（批次 3，澄清记录 c：配置固定角色 → specified；系统回落 → auto）。 */
    agentReason: 'specified' | 'auto';
    now: number;
  },
): RunRow | undefined {
  // m7 终审返工：渲染结果（含事件字段值）入库前脱敏（凭据样式 / 已知结构形态）。
  const safeInput = sanitizeValue(input.input) as string;
  const info = db
    .prepare(
      `INSERT INTO ai_workbench_runs
         (conversation_id, source, trigger_id, trigger_type, agent_id, agent_reason, status, input, title, model,
          started_by, started_at, created_at)
       VALUES (NULL, 'trigger', ?, ?, ?, ?, 'running', ?, ?, ?, 'system', ?, ?)`,
    )
    .run(
      input.triggerId,
      input.triggerType,
      input.agentId,
      input.agentReason,
      safeInput,
      input.title,
      input.model,
      input.now,
      input.now,
    );
  return getRun(db, Number(info.lastInsertRowid));
}

export interface TransitionFields {
  error?: string;
  budgetUsage?: string;
  interrupted?: boolean;
  finishedAt?: number;
  summary?: string;
  diagnosis?: string | null;
  usagePatch?: {
    tokensIn?: number;
    tokensOut?: number;
    cost?: number;
    rounds?: number;
    toolCalls?: number;
  };
}

type UsagePatch = NonNullable<TransitionFields['usagePatch']>;

/** 终态落库的用量合并：token / 成本累加，轮次与工具次数取较大值（内存计数已先占后用）。 */
function mergeUsage(
  current: RunRow,
  patch: UsagePatch | undefined,
): {
  tokensIn: number;
  tokensOut: number;
  cost: number;
  rounds: number;
  toolCalls: number;
} {
  const sum = (base: number, extra: number | undefined): number => (base || 0) + (extra ?? 0);
  const maxOf = (base: number, extra: number | undefined): number =>
    Math.max(base || 0, (extra ?? base) || 0);
  return {
    tokensIn: sum(current.tokens_in, patch?.tokensIn),
    tokensOut: sum(current.tokens_out, patch?.tokensOut),
    cost: sum(current.cost, patch?.cost),
    rounds: maxOf(current.rounds, patch?.rounds),
    toolCalls: maxOf(current.tool_calls, patch?.toolCalls),
  };
}

/** 条件更新：仅 running → next；影响行数 0 表示已被其他路径收尾（T8-02）。 */
export function transitionRunningRun(
  db: PlatformDatabase,
  runId: number,
  next: RunStatus,
  fields: TransitionFields,
  now: number,
): boolean {
  const current = getRun(db, runId);
  if (!current || current.status !== 'running') return false;
  if (!RUN_STATUSES.includes(next)) return false;
  const result = db
    .prepare("UPDATE ai_workbench_runs SET status = ? WHERE id = ? AND status = 'running'")
    .run(next, runId);
  if (Number(result.changes) !== 1) return false;
  const merged = mergeUsage(current, fields.usagePatch);
  db.prepare(
    `UPDATE ai_workbench_runs
     SET error = ?, budget_usage = ?, interrupted = ?, finished_at = ?, tokens_in = ?, tokens_out = ?,
         cost = ?, rounds = ?, tool_calls = ?, summary_json = ?, diagnosis_json = ?, event_cursor = ?
     WHERE id = ?`,
  ).run(
    fields.error ?? current.error ?? null,
    fields.budgetUsage ?? current.budget_usage ?? '{}',
    fields.interrupted ? 1 : current.interrupted,
    fields.finishedAt ?? now,
    merged.tokensIn,
    merged.tokensOut,
    merged.cost,
    merged.rounds,
    merged.toolCalls,
    fields.summary ?? current.summary_json ?? '{}',
    fields.diagnosis === undefined ? current.diagnosis_json : fields.diagnosis,
    maxEventSeq(db, runId),
    runId,
  );
  return true;
}

/** 工具调用次数随每次调用累加（含被拒分发，T5-01 计数口径与内存一致；AC-06-6 / AC-13-1）。 */
export function bumpRunToolCalls(db: PlatformDatabase, runId: number, delta: number): void {
  db.prepare('UPDATE ai_workbench_runs SET tool_calls = tool_calls + ? WHERE id = ?').run(
    delta,
    runId,
  );
}

/** 累计运行用量（running 阶段随调用推进，供详情与预算判定）。 */
export function accumulateRunUsage(
  db: PlatformDatabase,
  runId: number,
  patch: {
    tokensIn: number;
    tokensOut: number;
    cost: number;
    roundsDelta: number;
    toolCallsDelta: number;
  },
  usageEntry: unknown,
): void {
  const current = getRun(db, runId);
  if (!current) return;
  const entries = JSON.parse(current.usage_json || '[]') as unknown[];
  entries.push(usageEntry);
  db.prepare(
    `UPDATE ai_workbench_runs
     SET tokens_in = tokens_in + ?, tokens_out = tokens_out + ?, cost = cost + ?,
         rounds = rounds + ?, tool_calls = tool_calls + ?, usage_json = ?
     WHERE id = ?`,
  ).run(
    patch.tokensIn,
    patch.tokensOut,
    patch.cost,
    patch.roundsDelta,
    patch.toolCallsDelta,
    JSON.stringify(entries),
    runId,
  );
}

export interface AuditWriter {
  write(entry: {
    action: string;
    targetType: string;
    targetId?: number | null;
    targetName?: string;
    detail?: unknown;
    username?: string;
    ip?: string;
    requestId?: string;
    userAgent?: string;
  }): unknown;
}

/** 运行审计（T5-07 / T7-06）：终态审计脱离请求写，IP/UA 留空；detail 只记维度与数值。返回是否写入（失败由调用方告警）。 */
export function writeRunAudit(
  audit: AuditWriter | undefined,
  action: string,
  run: Pick<RunRow, 'id'>,
  detail: Record<string, unknown>,
  username: string,
  request?: { ip?: string; requestId?: string },
): boolean {
  if (!audit) return true;
  try {
    audit.write({
      action,
      targetType: 'ai_run',
      targetId: run.id,
      targetName: `运行 #${run.id}`,
      detail,
      username,
      ...(request ? { ip: request.ip ?? '', requestId: request.requestId ?? '' } : {}),
    });
    return true;
  } catch {
    return false;
  }
}

/** 终态事件追加后刷新游标（transitionRunningRun 在事件追加前取 maxEventSeq）。 */
export function setRunEventCursor(db: PlatformDatabase, runId: number): void {
  db.prepare('UPDATE ai_workbench_runs SET event_cursor = ? WHERE id = ?').run(
    maxEventSeq(db, runId),
    runId,
  );
}

/**
 * 终态事件单点（T5-07-1 / T8-05-4）：run.status（状态、原因类别、决定人）→ run.done（终态、用量、游标）。
 * 只追加事件不改状态；调用方随后做条件更新（其 event_cursor 取 maxEventSeq）。返回最后序号。
 */
export function emitTerminalEvents(
  db: PlatformDatabase,
  run: RunRow,
  input: {
    status: RunStatus;
    reason: string;
    actor: 'user' | 'system' | 'model' | 'runtime';
    error: string;
  },
  budgetUsage: string,
  now: number,
): number {
  const seq = maxEventSeq(db, run.id);
  appendRunEvent(
    db,
    run.id,
    seq + 1,
    'run.status',
    { status: input.status, reason: input.reason, actor: input.actor },
    now,
  );
  appendRunEvent(
    db,
    run.id,
    seq + 2,
    'run.done',
    {
      status: input.status,
      reason: input.reason,
      error: input.error || null,
      usage: {
        model: run.model,
        tokensIn: run.tokens_in,
        tokensOut: run.tokens_out,
        cost: run.cost,
        rounds: run.rounds,
        toolCalls: run.tool_calls,
      },
      budgetUsage: JSON.parse(budgetUsage || '{}') as unknown,
      cursor: seq + 2,
    },
    now,
  );
  return seq + 2;
}
