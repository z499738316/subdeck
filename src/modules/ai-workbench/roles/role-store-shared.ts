/*
 * 角色管理存储共享类型与工具（Phase 4 批 5，01 §4.2 / R-06…R-09 / R-19）：
 * 类型、行投影、可见性残留检查与改名级联、事务回滚与预算合并。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { isPlainObject } from '../../../shared/object.js';
import { parseToolPolicy } from '../runtime/agents.js';

export interface RoleManagementItem {
  id: number;
  name: string;
  builtin: boolean;
  enabled: boolean;
  modelOverride: string | null;
  systemPrompt: string;
  toolPolicy: string[];
  budgetPolicy: Record<string, unknown>;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface RoleRow {
  id: number;
  name: string;
  builtin: number;
  system_prompt: string;
  model_override: string | null;
  tool_policy: string;
  budget_policy: string;
  enabled: number;
  revision: number;
  created_at: number;
  updated_at: number;
}

export const ROLE_COLUMNS =
  'id, name, builtin, system_prompt, model_override, tool_policy, budget_policy, enabled, revision, created_at, updated_at';

export type RoleStoreFailCode =
  | 'not_found'
  | 'revision_conflict'
  | 'agent_name_conflict'
  | 'agent_builtin_protected'
  | 'agent_in_use'
  | 'agent_last_enabled'
  | 'agent_visibility_residue'
  | 'budget_corrupt'
  | 'builtin_rename';

export type RoleStoreResult =
  | {
      ok: true;
      item?: RoleManagementItem;
      changed?: boolean;
      fields?: string[];
      renamedFrom?: string;
      deletedToolCount?: number;
    }
  | { ok: false; code: RoleStoreFailCode };

export interface CreateRoleValues {
  name: string;
  systemPrompt: string;
  modelOverride: string | null;
  toolPolicy: string[];
  budgetPolicy: Record<string, number | null>;
  enabled: boolean;
}

export interface UpdateRoleValues {
  expectedRevision: number;
  name?: string;
  systemPrompt?: string;
  modelOverride?: string | null;
  toolPolicy?: string[];
  budgetPolicy?: Record<string, number | null>;
  enabled?: boolean;
}

export type UpdateCandidate = UpdateRoleValues;

export function parseBudgetObject(text: unknown): Record<string, unknown> {
  if (typeof text !== 'string' || !text.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function parseBudgetForUpdate(text: unknown): Record<string, unknown> | null {
  if (typeof text !== 'string' || !text.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function roleItemOf(row: RoleRow): RoleManagementItem {
  return {
    id: Number(row.id),
    name: String(row.name ?? ''),
    builtin: Number(row.builtin) === 1,
    enabled: Number(row.enabled) === 1,
    modelOverride:
      row.model_override === null || row.model_override === undefined
        ? null
        : String(row.model_override),
    systemPrompt: String(row.system_prompt ?? ''),
    toolPolicy: parseToolPolicy(row.tool_policy),
    budgetPolicy: parseBudgetObject(row.budget_policy),
    revision: Number(row.revision),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function readRoleRow(db: PlatformDatabase, id: number): RoleRow | undefined {
  return db.prepare(`SELECT ${ROLE_COLUMNS} FROM ai_workbench_agents WHERE id = ?`).get(id) as
    RoleRow | undefined;
}

function parseVisibilityArray(value: unknown): unknown[] | null {
  try {
    const parsed: unknown = JSON.parse(String(value ?? '[]'));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** 该名称是否出现在任一能力的 role_visibility 名单中（失败关闭口径：残留即命中）。 */
export function capabilityHasRoleVisibility(db: PlatformDatabase, name: string): boolean {
  const rows = db.prepare('SELECT role_visibility FROM ai_workbench_capabilities').all() as Array<{
    role_visibility: unknown;
  }>;
  for (const row of rows) {
    const list = parseVisibilityArray(row.role_visibility);
    if (list && list.includes(name)) return true;
  }
  return false;
}

/** 改名级联：仅原位替换包含旧名的数组元素；非数组 / 无旧名的名单保持原样。 */
export function cascadeVisibilityRename(
  db: PlatformDatabase,
  oldName: string,
  newName: string,
): void {
  const rows = db
    .prepare('SELECT tool_name, role_visibility FROM ai_workbench_capabilities')
    .all() as Array<{ tool_name: unknown; role_visibility: unknown }>;
  const update = db.prepare(
    'UPDATE ai_workbench_capabilities SET role_visibility = ? WHERE tool_name = ?',
  );
  for (const row of rows) {
    const list = parseVisibilityArray(row.role_visibility);
    if (!list || !list.includes(oldName)) continue;
    const next = list.map((item) => (item === oldName ? newName : item));
    update.run(JSON.stringify(next), String(row.tool_name));
  }
}

export function changesOf(result: unknown): number {
  const raw = (result as { changes?: number | bigint } | undefined)?.changes;
  return typeof raw === 'bigint' ? Number(raw) : Number(raw ?? 0);
}

export function rollbackQuiet(db: PlatformDatabase): void {
  try {
    db.exec('ROLLBACK');
  } catch {
    /* 事务可能已回滚 */
  }
}

export function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

export function sameRecord(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => Object.hasOwn(b, key) && a[key] === b[key]);
}

export function mergeBudget(
  currentText: unknown,
  patch: Record<string, number | null>,
): { ok: true; value: Record<string, unknown>; changed: boolean } | { ok: false } {
  const current = parseBudgetForUpdate(currentText);
  if (!current) return { ok: false };
  const next: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return { ok: true, value: next, changed: !sameRecord(current, next) };
}
