/*
 * 角色管理服务（Phase 4 批 5，01 §4.2）：字段校验 → 存储事务 → 审计写入一处闭环。
 * 路由层只消费本模块结果并映射为标准 HTTP 错误（固定文案、不带 details）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import type { AuditWriter } from '../runtime/store.js';
import { safeTargetName } from '../proposals/domain-budget-common.js';
import { AGENT_AUDIT_ACTIONS } from './role-constants.js';
import {
  parseCreateInput,
  parseUpdateInput,
  storeFailure,
  type RoleServiceResult,
} from './role-service-fields.js';
import {
  createRoleRow,
  deleteRoleRow,
  listRoleItems,
  updateRoleRow,
  type RoleManagementItem,
  type RoleStoreResult,
} from './role-store.js';

export type { RoleManagementItem } from './role-store.js';
export type { RoleFieldError, RoleServiceResult } from './role-service-fields.js';

export interface RoleActor {
  username: string;
  ip?: string;
  requestId?: string;
}

export interface RoleServiceDeps {
  db: PlatformDatabase;
  audit?: AuditWriter;
  now?: () => number;
  warn?: (message: string, fields?: Record<string, unknown>) => void;
}

function writeRoleAudit(
  deps: RoleServiceDeps,
  action: string,
  id: number,
  name: string,
  detail: Record<string, unknown>,
  actor: RoleActor,
): void {
  if (!deps.audit) return;
  try {
    deps.audit.write({
      action,
      targetType: 'ai_agent',
      targetId: id,
      targetName: safeTargetName(name),
      detail,
      username: actor.username,
      ip: actor.ip ?? '',
      requestId: actor.requestId ?? '',
    });
  } catch {
    deps.warn?.('ai.agent 审计写入失败', { action, targetId: id });
  }
}

function createdAuditDetail(item: RoleManagementItem): Record<string, unknown> {
  return {
    builtin: false,
    toolCount: item.toolPolicy.length,
    modelOverrideSet: item.modelOverride !== null,
    budgetKeys: Object.keys(item.budgetPolicy).sort(),
  };
}

function updatedAuditDetail(
  result: Extract<RoleStoreResult, { ok: true }>,
  item: RoleManagementItem,
): Record<string, unknown> {
  const fields = result.fields ?? [];
  const detail: Record<string, unknown> = { fields };
  if (result.renamedFrom !== undefined) detail.renamedFrom = result.renamedFrom;
  if (fields.includes('enabled')) detail.enabled = item.enabled;
  if (fields.includes('toolPolicy')) detail.toolCount = item.toolPolicy.length;
  if (fields.includes('modelOverride')) detail.modelOverrideSet = item.modelOverride !== null;
  if (fields.includes('budgetPolicy')) {
    detail.budgetKeys = Object.keys(item.budgetPolicy).sort();
  }
  return detail;
}

function createRole(
  deps: RoleServiceDeps,
  now: () => number,
  input: unknown,
  actor: RoleActor,
): RoleServiceResult {
  const parsed = parseCreateInput(input);
  if (!parsed.ok) return parsed.result;
  const result = createRoleRow(deps.db, parsed.values, now());
  if (!result.ok) return storeFailure(result.code);
  const item = result.item as RoleManagementItem;
  writeRoleAudit(
    deps,
    AGENT_AUDIT_ACTIONS.created,
    item.id,
    item.name,
    createdAuditDetail(item),
    actor,
  );
  return { ok: true, role: item, changed: true };
}

function updateRole(
  deps: RoleServiceDeps,
  now: () => number,
  id: number,
  input: unknown,
  actor: RoleActor,
): RoleServiceResult {
  const parsed = parseUpdateInput(input);
  if (!parsed.ok) return parsed.result;
  const result = updateRoleRow(deps.db, id, parsed.update, now());
  if (!result.ok) return storeFailure(result.code);
  const item = result.item as RoleManagementItem | undefined;
  if (result.changed && item) {
    const detail = updatedAuditDetail(result, item);
    writeRoleAudit(deps, AGENT_AUDIT_ACTIONS.updated, item.id, item.name, detail, actor);
  }
  return { ok: true, role: item, changed: result.changed === true };
}

function deleteRole(deps: RoleServiceDeps, id: number, actor: RoleActor): RoleServiceResult {
  const result = deleteRoleRow(deps.db, id);
  if (!result.ok) return storeFailure(result.code);
  writeRoleAudit(
    deps,
    AGENT_AUDIT_ACTIONS.deleted,
    id,
    result.name,
    { toolCount: result.toolCount },
    actor,
  );
  return { ok: true };
}

export function createRoleService(deps: RoleServiceDeps) {
  const now = deps.now ?? Date.now;
  return {
    listRoles(): RoleManagementItem[] {
      return listRoleItems(deps.db);
    },
    createRole(input: unknown, actor: RoleActor): RoleServiceResult {
      return createRole(deps, now, input, actor);
    },
    updateRole(id: number, input: unknown, actor: RoleActor): RoleServiceResult {
      return updateRole(deps, now, id, input, actor);
    },
    deleteRole(id: number, actor: RoleActor): RoleServiceResult {
      return deleteRole(deps, id, actor);
    },
  };
}
