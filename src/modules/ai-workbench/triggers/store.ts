/*
 * 触发器数据访问（Phase 2 批次 1，迁移 019）：
 * - 全部读写使用显式列清单，禁止 SELECT * 与整行展开——webhook_token 列永不出现在
 *   INSERT / UPDATE / SELECT / 投影中（T4-01：本批恒空，任何写路径不写入该列）；
 * - 每个写方法为单条原子语句（执行出错不留半行，T3-01-4）；唯一性以 UNIQUE(name) 为准，
 *   INSERT 捕获唯一约束冲突并映射为固定中文失败（不含表名 / 列名 / SQL 文本）；
 * - 只读列表与详情为管理只读投影：列表不带正文（prompt_template / filter / delivery /
 *   dedupe），详情带全（取舍 3）；任何响应不回传 webhook_token 及其派生值。
 */
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';

export const TRIGGER_TABLE = 'ai_workbench_triggers';

/** 全量行（读侧显式列清单；不含 webhook_token；preset_key 批次 3 只读回显）。 */
const ROW_COLUMNS =
  'id, name, type, schedule, event_key, filter, agent_id, prompt_template, delivery, dedupe, enabled, last_fired_at, preset_key, created_by, created_at, updated_at';

export interface TriggerRow {
  id: number;
  name: string;
  type: string;
  schedule: string | null;
  event_key: string | null;
  filter: string;
  agent_id: number | null;
  prompt_template: string;
  delivery: string;
  dedupe: string;
  enabled: number;
  last_fired_at: number | null;
  /** 值班总结预设键（迁移 021；只由服务端常量写入、创建后不可变，普通触发器恒 NULL）。 */
  preset_key: string | null;
  created_by: string;
  created_at: number;
  updated_at: number;
}

export class TriggerUniqueNameError extends Error {
  constructor() {
    // 固定中文失败类别：不含表名、列名、SQL 文本与原始异常消息（T3-01-2）。
    super('触发器名称已存在，无法保存');
    this.name = 'TriggerUniqueNameError';
  }
}

function uniqueConflict(err: unknown): boolean {
  const message = err instanceof Error ? String(err.message) : '';
  return /UNIQUE constraint failed/i.test(message);
}

function readRow(row: SqlRow | undefined): TriggerRow | undefined {
  if (!row) return undefined;
  return row as unknown as TriggerRow;
}

export function getTriggerRow(db: PlatformDatabase, id: number): TriggerRow | undefined {
  return readRow(
    db.prepare(`SELECT ${ROW_COLUMNS} FROM ${TRIGGER_TABLE} WHERE id = ?`).get(id) as SqlRow,
  );
}

export function findTriggerByName(db: PlatformDatabase, name: string): TriggerRow | undefined {
  return readRow(
    db.prepare(`SELECT ${ROW_COLUMNS} FROM ${TRIGGER_TABLE} WHERE name = ?`).get(name) as SqlRow,
  );
}

/** 全部触发器（管理只读列表；编号倒序，不分页——01 §4.4）。 */
export function listTriggerRows(db: PlatformDatabase): TriggerRow[] {
  return db
    .prepare(`SELECT ${ROW_COLUMNS} FROM ${TRIGGER_TABLE} ORDER BY id DESC`)
    .all() as unknown as TriggerRow[];
}

export function triggerNameTaken(db: PlatformDatabase, name: string, excludeId?: number): boolean {
  const row = db.prepare('SELECT id FROM ai_workbench_triggers WHERE name = ?').get(name) as
    { id: unknown } | undefined;
  if (!row) return false;
  return excludeId === undefined || Number(row.id) !== Number(excludeId);
}

export function agentIdByName(db: PlatformDatabase, name: string): number | null {
  const row = db
    .prepare('SELECT id FROM ai_workbench_agents WHERE name = ? AND enabled = 1')
    .get(name) as { id: unknown } | undefined;
  return row ? Number(row.id) : null;
}

/** 角色 id → 名称（投影回显；行被删/禁用后仍按 id 取名，取不到返回 null = 自动）。 */
export function agentNameById(db: PlatformDatabase, id: number | null): string | null {
  if (id === null) return null;
  const row = db.prepare('SELECT name FROM ai_workbench_agents WHERE id = ?').get(id) as
    { name: unknown } | undefined;
  return row ? String(row.name) : null;
}

export interface InsertTriggerInput {
  name: string;
  type: string;
  schedule: string | null;
  event_key: string | null;
  filter: string;
  agent_id: number | null;
  prompt_template: string;
  delivery: string;
  dedupe: string;
  /** 创建固定启用（01 §4.3：创建即启用；本批启用不执行）。 */
  enabled?: number;
  createdBy: string;
  now: number;
  /** 预设键：只由服务端「创建值班总结」提案执行路径传常量；工具入参永不携带（T-D-01）。 */
  preset_key?: string | null;
}

/** 创建（列清单显式、永不包含 webhook_token；唯一约束冲突映射为固定失败）。 */
export function insertTrigger(db: PlatformDatabase, input: InsertTriggerInput): TriggerRow {
  try {
    const info = db
      .prepare(
        `INSERT INTO ${TRIGGER_TABLE}
           (name, type, schedule, event_key, filter, agent_id, prompt_template, delivery,
            dedupe, enabled, preset_key, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.name,
        input.type,
        input.schedule,
        input.event_key,
        input.filter,
        input.agent_id,
        input.prompt_template,
        input.delivery,
        input.dedupe,
        input.enabled ?? 1,
        input.preset_key ?? null,
        input.createdBy,
        input.now,
        input.now,
      );
    const id = Number(info.lastInsertRowid);
    const row = getTriggerRow(db, id);
    if (!row) throw new Error('触发器落库后读取失败');
    return row;
  } catch (err) {
    if (uniqueConflict(err)) throw new TriggerUniqueNameError();
    throw err;
  }
}

export interface UpdateTriggerInput {
  id: number;
  name: string;
  schedule: string | null;
  event_key: string | null;
  filter: string;
  agent_id: number | null;
  prompt_template: string;
  delivery: string;
  dedupe: string;
  now: number;
}

/** 更新（只改可改字段；类型 / 启用状态 / 创建者不变；updated_at 刷新）。 */
export function updateTrigger(
  db: PlatformDatabase,
  input: UpdateTriggerInput,
): TriggerRow | undefined {
  try {
    db.prepare(
      `UPDATE ${TRIGGER_TABLE}
          SET name = ?, schedule = ?, event_key = ?, filter = ?, agent_id = ?,
              prompt_template = ?, delivery = ?, dedupe = ?, updated_at = ?
        WHERE id = ?`,
    ).run(
      input.name,
      input.schedule,
      input.event_key,
      input.filter,
      input.agent_id,
      input.prompt_template,
      input.delivery,
      input.dedupe,
      input.now,
      input.id,
    );
  } catch (err) {
    if (uniqueConflict(err)) throw new TriggerUniqueNameError();
    throw err;
  }
  return getTriggerRow(db, input.id);
}

/** 启停（只改启用状态；其余字段不变）。 */
export function setTriggerEnabled(
  db: PlatformDatabase,
  id: number,
  enabled: boolean,
  now: number,
): TriggerRow | undefined {
  db.prepare('UPDATE ai_workbench_triggers SET enabled = ?, updated_at = ? WHERE id = ?').run(
    enabled ? 1 : 0,
    now,
    id,
  );
  return getTriggerRow(db, id);
}

/** 删除（运行表 trigger_id 由外键 ON DELETE SET NULL 置空，trigger_type 保留）。 */
export function removeTrigger(db: PlatformDatabase, id: number): boolean {
  const result = db.prepare(`DELETE FROM ${TRIGGER_TABLE} WHERE id = ?`).run(id);
  return Number(result.changes) === 1;
}
