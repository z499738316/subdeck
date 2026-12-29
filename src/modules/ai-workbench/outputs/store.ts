/*
 * 产出数据访问（Phase 3 批次 1，迁移 022）：
 * - 全部读写使用显式列清单，禁止 SELECT *；outputs 表只被校验 / 存储 / 投影触碰；
 * - 每个写方法为单条原子语句（执行出错不留半行）；标题唯一以 UNIQUE(title) 为准，
 *   INSERT / UPDATE 捕获唯一约束冲突并映射为固定中文失败（不含表名 / 列名 / SQL 文本）；
 * - 创建固定启用（启用状态不由提案指定）；更新只改可改字段（title / definition /
 *   schedule / delivery），enabled / type / created_by / content / last_generated_at 不变；
 * - content / last_generated_at 由执行引擎经条件更新写入（引擎写路径不经过本模块的 update）。
 */
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';

export const OUTPUT_TABLE = 'ai_workbench_outputs';

/** 全量行（详情 / 提案域读写）。 */
const ROW_COLUMNS =
  'id, type, title, definition, schedule, delivery, enabled, last_generated_at, content, created_by, created_at, updated_at';
/** 列表查询列（不含 content 正文，避免大体积生成物进入列表读取）。 */
const LIST_COLUMNS =
  'id, type, title, definition, schedule, delivery, enabled, last_generated_at, created_by, created_at, updated_at';

export interface OutputRow {
  id: number;
  type: string;
  title: string;
  definition: string;
  schedule: string | null;
  delivery: string;
  enabled: number;
  last_generated_at: number | null;
  /** 最近一次生成物正文（报表全文 / 复盘取证草稿；由执行引擎写入；列表查询不读取该列）。 */
  content?: string | null;
  created_by: string | null;
  created_at: number;
  updated_at: number;
}

export class OutputUniqueTitleError extends Error {
  constructor() {
    super('产出标题重复，无法保存');
    this.name = 'OutputUniqueTitleError';
  }
}

function uniqueConflict(err: unknown): boolean {
  const message = err instanceof Error ? String(err.message) : '';
  return /UNIQUE constraint failed/i.test(message);
}

function readRow(row: SqlRow | undefined): OutputRow | undefined {
  if (!row) return undefined;
  return row as unknown as OutputRow;
}

export function getOutputRow(db: PlatformDatabase, id: number): OutputRow | undefined {
  return readRow(
    db.prepare(`SELECT ${ROW_COLUMNS} FROM ${OUTPUT_TABLE} WHERE id = ?`).get(id) as SqlRow,
  );
}

/** 全部产出（管理只读列表；编号倒序，不分页）。 */
export function listOutputRows(db: PlatformDatabase): OutputRow[] {
  return db
    .prepare(`SELECT ${LIST_COLUMNS} FROM ${OUTPUT_TABLE} ORDER BY id DESC`)
    .all() as unknown as OutputRow[];
}

export function outputTitleTaken(db: PlatformDatabase, title: string, excludeId?: number): boolean {
  const row = db.prepare('SELECT id FROM ai_workbench_outputs WHERE title = ?').get(title) as
    { id: unknown } | undefined;
  if (!row) return false;
  return excludeId === undefined || Number(row.id) !== Number(excludeId);
}

export interface InsertOutputInput {
  title: string;
  type: string;
  definition: string;
  schedule: string | null;
  delivery: string;
  createdBy: string;
  now: number;
}

/** 创建（固定启用；content / last_generated_at 初始为空；唯一约束冲突映射固定中文失败）。 */
export function insertOutput(db: PlatformDatabase, input: InsertOutputInput): OutputRow {
  try {
    const info = db
      .prepare(
        `INSERT INTO ${OUTPUT_TABLE}
           (type, title, definition, schedule, delivery, enabled, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .run(
        input.type,
        input.title,
        input.definition,
        input.schedule,
        input.delivery,
        input.createdBy,
        input.now,
        input.now,
      );
    const row = getOutputRow(db, Number(info.lastInsertRowid));
    if (!row) throw new Error('产出落库后读取失败');
    return row;
  } catch (err) {
    if (uniqueConflict(err)) throw new OutputUniqueTitleError();
    throw err;
  }
}

export interface UpdateOutputInput {
  id: number;
  title: string;
  definition: string;
  schedule: string | null;
  delivery: string;
  now: number;
}

/** 更新（只改可改字段；类型 / 启用状态 / 创建者 / content / last_generated_at 不变）。 */
export function updateOutput(
  db: PlatformDatabase,
  input: UpdateOutputInput,
): OutputRow | undefined {
  try {
    db.prepare(
      `UPDATE ${OUTPUT_TABLE}
          SET title = ?, definition = ?, schedule = ?, delivery = ?, updated_at = ?
        WHERE id = ?`,
    ).run(input.title, input.definition, input.schedule, input.delivery, input.now, input.id);
  } catch (err) {
    if (uniqueConflict(err)) throw new OutputUniqueTitleError();
    throw err;
  }
  return getOutputRow(db, input.id);
}

/** 启停（只改启用状态与更新时间；其余字段不变）。 */
export function setOutputEnabled(
  db: PlatformDatabase,
  id: number,
  enabled: boolean,
  now: number,
): OutputRow | undefined {
  db.prepare('UPDATE ai_workbench_outputs SET enabled = ?, updated_at = ? WHERE id = ?').run(
    enabled ? 1 : 0,
    now,
    id,
  );
  return getOutputRow(db, id);
}

/** 删除（无外键；返回是否命中恰一行）。 */
export function removeOutput(db: PlatformDatabase, id: number): boolean {
  const result = db.prepare(`DELETE FROM ${OUTPUT_TABLE} WHERE id = ?`).run(id);
  return Number(result.changes) === 1;
}
