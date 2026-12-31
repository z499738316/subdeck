/*
 * 角色管理数据访问与事务（Phase 4 批 5，01 §4.2 / R-06…R-09 / R-19）：
 * - 创建 / 改名对 role_visibility 残留检查（409 语义由服务层映射）；
 * - 改名在同一 BEGIN IMMEDIATE 事务内原位替换自身旧名（非数组 / 无旧名名单不动）；
 * - 删除前检查任意触发器引用（启用或停用均计），不触碰 role_visibility；
 * - CAS：expectedRevision 校验与 UPDATE … WHERE id = ? AND revision = ? 同事务、无 await；
 *   无实际变化不递增 revision；确有变化 revision + 1 并更新 updated_at；
 * - role item 投影：budgetPolicy 为库内原始对象（非法 JSON → {}）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { parseToolPolicy } from '../runtime/agents.js';
import {
  ROLE_COLUMNS,
  capabilityHasRoleVisibility,
  cascadeVisibilityRename,
  changesOf,
  mergeBudget,
  parseBudgetObject,
  readRoleRow,
  roleItemOf,
  rollbackQuiet,
  sameStringArray,
  type CreateRoleValues,
  type RoleManagementItem,
  type RoleRow,
  type RoleStoreFailCode,
  type RoleStoreResult,
  type UpdateCandidate,
} from './role-store-shared.js';

export { capabilityHasRoleVisibility } from './role-store-shared.js';
export type {
  CreateRoleValues,
  RoleManagementItem,
  RoleStoreFailCode,
  RoleStoreResult,
  UpdateRoleValues,
} from './role-store-shared.js';

export function listRoleItems(db: PlatformDatabase): RoleManagementItem[] {
  const rows = db
    .prepare(`SELECT ${ROLE_COLUMNS} FROM ai_workbench_agents ORDER BY id`)
    .all() as unknown as RoleRow[];
  return rows.map(roleItemOf);
}

export function createRoleRow(
  db: PlatformDatabase,
  values: CreateRoleValues,
  now: number,
): RoleStoreResult {
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db
      .prepare('SELECT 1 AS hit FROM ai_workbench_agents WHERE name = ?')
      .get(values.name);
    if (existing) {
      rollbackQuiet(db);
      return { ok: false, code: 'agent_name_conflict' };
    }
    if (capabilityHasRoleVisibility(db, values.name)) {
      rollbackQuiet(db);
      return { ok: false, code: 'agent_visibility_residue' };
    }
    const budget: Record<string, number> = {};
    for (const [key, value] of Object.entries(values.budgetPolicy)) {
      if (value !== null) budget[key] = value;
    }
    const info = db
      .prepare(
        `INSERT INTO ai_workbench_agents
           (name, builtin, system_prompt, model_override, tool_policy, budget_policy, enabled, revision, created_at, updated_at)
         VALUES (?, 0, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(
        values.name,
        values.systemPrompt,
        values.modelOverride,
        JSON.stringify(values.toolPolicy),
        JSON.stringify(budget),
        values.enabled ? 1 : 0,
        now,
        now,
      );
    const row = readRoleRow(db, Number(info.lastInsertRowid));
    db.exec('COMMIT');
    return { ok: true, item: row ? roleItemOf(row) : undefined, changed: true };
  } catch (error) {
    rollbackQuiet(db);
    throw error;
  }
}

interface UpdateDraft {
  nextName: string;
  nextPrompt: string;
  nextModel: string | null;
  nextTools: string[];
  nextBudget: Record<string, unknown>;
  nextEnabled: boolean;
  fields: string[];
  renamedFrom?: string;
}

function draftOf(row: RoleRow): UpdateDraft {
  return {
    nextName: String(row.name),
    nextPrompt: String(row.system_prompt),
    nextModel: row.model_override === null ? null : String(row.model_override),
    nextTools: parseToolPolicy(row.tool_policy),
    nextBudget: parseBudgetObject(row.budget_policy),
    nextEnabled: Number(row.enabled) === 1,
    fields: [],
  };
}

function patchName(
  db: PlatformDatabase,
  id: number,
  row: RoleRow,
  input: UpdateCandidate,
  draft: UpdateDraft,
): RoleStoreFailCode | null {
  if (!Object.hasOwn(input, 'name') || input.name === undefined || input.name === draft.nextName) {
    return null;
  }
  if (Number(row.builtin) === 1) return 'builtin_rename';
  const conflict = db
    .prepare('SELECT 1 AS hit FROM ai_workbench_agents WHERE name = ? AND id <> ?')
    .get(input.name, id);
  if (conflict) return 'agent_name_conflict';
  if (capabilityHasRoleVisibility(db, input.name)) return 'agent_visibility_residue';
  draft.renamedFrom = draft.nextName;
  draft.nextName = input.name;
  draft.fields.push('name');
  return null;
}

function patchContent(input: UpdateCandidate, draft: UpdateDraft): void {
  if (
    Object.hasOwn(input, 'systemPrompt') &&
    input.systemPrompt !== undefined &&
    input.systemPrompt !== draft.nextPrompt
  ) {
    draft.nextPrompt = input.systemPrompt;
    draft.fields.push('systemPrompt');
  }
  if (Object.hasOwn(input, 'modelOverride') && input.modelOverride !== undefined) {
    if (input.modelOverride !== draft.nextModel) {
      draft.nextModel = input.modelOverride;
      draft.fields.push('modelOverride');
    }
  }
  if (Object.hasOwn(input, 'toolPolicy') && input.toolPolicy !== undefined) {
    if (!sameStringArray(draft.nextTools, input.toolPolicy)) {
      draft.nextTools = input.toolPolicy;
      draft.fields.push('toolPolicy');
    }
  }
}

function patchBudget(
  row: RoleRow,
  input: UpdateCandidate,
  draft: UpdateDraft,
): RoleStoreFailCode | null {
  if (!Object.hasOwn(input, 'budgetPolicy') || input.budgetPolicy === undefined) return null;
  const merged = mergeBudget(row.budget_policy, input.budgetPolicy);
  if (!merged.ok) return 'budget_corrupt';
  if (merged.changed) {
    draft.nextBudget = merged.value;
    draft.fields.push('budgetPolicy');
  }
  return null;
}

function patchEnabled(
  db: PlatformDatabase,
  input: UpdateCandidate,
  draft: UpdateDraft,
): RoleStoreFailCode | null {
  if (!Object.hasOwn(input, 'enabled') || input.enabled === undefined) return null;
  if (input.enabled === draft.nextEnabled) return null;
  if (draft.nextEnabled && !input.enabled) {
    const count = db
      .prepare('SELECT COUNT(*) AS n FROM ai_workbench_agents WHERE enabled = 1')
      .get() as { n: unknown };
    if (Number(count.n) <= 1) return 'agent_last_enabled';
  }
  draft.nextEnabled = input.enabled;
  draft.fields.push('enabled');
  return null;
}

function patchDraft(
  db: PlatformDatabase,
  id: number,
  row: RoleRow,
  input: UpdateCandidate,
  draft: UpdateDraft,
): RoleStoreFailCode | null {
  return (
    patchName(db, id, row, input, draft) ??
    patchBudget(row, input, draft) ??
    patchEnabled(db, input, draft) ??
    (patchContent(input, draft), null)
  );
}

function writeDraft(
  db: PlatformDatabase,
  id: number,
  expectedRevision: number,
  draft: UpdateDraft,
  now: number,
): boolean {
  const renameSql = `UPDATE ai_workbench_agents
      SET name = ?, system_prompt = ?, model_override = ?, tool_policy = ?, budget_policy = ?,
          enabled = ?, revision = revision + 1, updated_at = ?
    WHERE id = ? AND revision = ? AND builtin = 0`;
  const updateSql = `UPDATE ai_workbench_agents
      SET name = ?, system_prompt = ?, model_override = ?, tool_policy = ?, budget_policy = ?,
          enabled = ?, revision = revision + 1, updated_at = ?
    WHERE id = ? AND revision = ?`;
  const result = db
    .prepare(draft.fields.includes('name') ? renameSql : updateSql)
    .run(
      draft.nextName,
      draft.nextPrompt,
      draft.nextModel,
      JSON.stringify(draft.nextTools),
      JSON.stringify(draft.nextBudget),
      draft.nextEnabled ? 1 : 0,
      now,
      id,
      expectedRevision,
    );
  return changesOf(result) === 1;
}

export function updateRoleRow(
  db: PlatformDatabase,
  id: number,
  input: UpdateCandidate,
  now: number,
): RoleStoreResult {
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = readRoleRow(db, id);
    if (!row) {
      rollbackQuiet(db);
      return { ok: false, code: 'not_found' };
    }
    if (Number(row.revision) !== input.expectedRevision) {
      rollbackQuiet(db);
      return { ok: false, code: 'revision_conflict' };
    }
    const draft = draftOf(row);
    const failed = patchDraft(db, id, row, input, draft);
    if (failed !== null) {
      rollbackQuiet(db);
      return { ok: false, code: failed };
    }
    if (draft.fields.length === 0) {
      db.exec('COMMIT');
      return { ok: true, item: roleItemOf(row), changed: false };
    }
    if (!writeDraft(db, id, input.expectedRevision, draft, now)) {
      rollbackQuiet(db);
      return { ok: false, code: 'revision_conflict' };
    }
    if (draft.renamedFrom !== undefined) {
      cascadeVisibilityRename(db, draft.renamedFrom, draft.nextName);
    }
    const updated = readRoleRow(db, id);
    db.exec('COMMIT');
    return {
      ok: true,
      item: updated ? roleItemOf(updated) : undefined,
      changed: true,
      fields: [...draft.fields].sort(),
      ...(draft.renamedFrom !== undefined ? { renamedFrom: draft.renamedFrom } : {}),
    };
  } catch (error) {
    rollbackQuiet(db);
    throw error;
  }
}

export function deleteRoleRow(
  db: PlatformDatabase,
  id: number,
): { ok: true; toolCount: number; name: string } | { ok: false; code: RoleStoreFailCode } {
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db
      .prepare('SELECT id, name, builtin, tool_policy FROM ai_workbench_agents WHERE id = ?')
      .get(id) as { id: number; name: string; builtin: number; tool_policy: string } | undefined;
    if (!row) {
      rollbackQuiet(db);
      return { ok: false, code: 'not_found' };
    }
    if (Number(row.builtin) === 1) {
      rollbackQuiet(db);
      return { ok: false, code: 'agent_builtin_protected' };
    }
    const used = db
      .prepare('SELECT 1 AS hit FROM ai_workbench_triggers WHERE agent_id = ? LIMIT 1')
      .get(id);
    if (used) {
      rollbackQuiet(db);
      return { ok: false, code: 'agent_in_use' };
    }
    // Phase 4 批 7：角色删除同事务显式清理外部 MCP 授权行（FK CASCADE 双保险）。
    db.prepare('DELETE FROM ai_workbench_external_mcp_grants WHERE agent_id = ?').run(id);
    const result = db
      .prepare('DELETE FROM ai_workbench_agents WHERE id = ? AND builtin = 0')
      .run(id);
    if (changesOf(result) !== 1) {
      rollbackQuiet(db);
      return { ok: false, code: 'not_found' };
    }
    db.exec('COMMIT');
    return { ok: true, toolCount: parseToolPolicy(row.tool_policy).length, name: String(row.name) };
  } catch (error) {
    rollbackQuiet(db);
    throw error;
  }
}
