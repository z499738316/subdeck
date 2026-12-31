/*
 * 角色管理字段校验与错误映射（Phase 4 批 5，01 §4.2）：
 * 创建 / 更新入参键白名单、字段细校验与 store 失败码映射；可见性残留预检统一在
 * store（创建/改名事务）内、置于内置与名称冲突校验之后（批次 9 F10 #2）。
 */
import { isPlainObject } from '../../../shared/object.js';
import { ROLE_MESSAGES } from './role-constants.js';
import {
  validateBudgetPolicy,
  validateModelOverride,
  validateRoleName,
  validateSystemPrompt,
  validateToolPolicy,
} from './role-validation.js';
import {
  type CreateRoleValues,
  type RoleManagementItem,
  type RoleStoreFailCode,
  type UpdateRoleValues,
} from './role-store.js';

export interface RoleFieldError {
  path: string;
  message: string;
}

export type RoleServiceResult =
  | { ok: true; role?: RoleManagementItem; changed?: boolean }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      fieldErrors?: RoleFieldError[];
    };

const CREATE_KEYS = new Set([
  'name',
  'systemPrompt',
  'modelOverride',
  'toolPolicy',
  'budgetPolicy',
  'enabled',
]);
const UPDATE_KEYS = new Set([
  'expectedRevision',
  'name',
  'systemPrompt',
  'modelOverride',
  'toolPolicy',
  'budgetPolicy',
  'enabled',
]);
const VALIDATION_MESSAGE = '请求参数校验未通过';
export const GENERIC_TYPE_MESSAGE = '格式不正确';

export function failValidation(fieldErrors: RoleFieldError[], message = VALIDATION_MESSAGE) {
  return {
    ok: false as const,
    status: 422,
    code: 'validation_failed',
    message,
    fieldErrors,
  };
}

function hasUnknownKey(body: Record<string, unknown>, allowed: Set<string>): boolean {
  return Object.keys(body).some((key) => !allowed.has(key));
}

export function storeFailure(code: RoleStoreFailCode): RoleServiceResult {
  switch (code) {
    case 'not_found':
      return { ok: false, status: 404, code: 'not_found', message: ROLE_MESSAGES.notFound };
    case 'revision_conflict':
      return {
        ok: false,
        status: 409,
        code: 'revision_conflict',
        message: ROLE_MESSAGES.revisionConflict,
      };
    case 'agent_name_conflict':
      return {
        ok: false,
        status: 409,
        code: 'agent_name_conflict',
        message: ROLE_MESSAGES.nameConflict,
      };
    case 'agent_builtin_protected':
      return {
        ok: false,
        status: 409,
        code: 'agent_builtin_protected',
        message: ROLE_MESSAGES.builtinProtected,
      };
    case 'agent_in_use':
      return { ok: false, status: 409, code: 'agent_in_use', message: ROLE_MESSAGES.inUse };
    case 'agent_last_enabled':
      return {
        ok: false,
        status: 409,
        code: 'agent_last_enabled',
        message: ROLE_MESSAGES.lastEnabled,
      };
    case 'agent_visibility_residue':
      return {
        ok: false,
        status: 409,
        code: 'agent_visibility_residue',
        message: ROLE_MESSAGES.visibilityResidue,
      };
    case 'builtin_rename':
      return failValidation([{ path: 'body.name', message: ROLE_MESSAGES.nameBuiltinReadonly }]);
    case 'budget_corrupt':
      return failValidation([{ path: 'body.budgetPolicy', message: ROLE_MESSAGES.budgetCorrupt }]);
  }
}

function collectEnabled(
  input: Record<string, unknown>,
  fieldErrors: RoleFieldError[],
  fallback: boolean,
): boolean {
  if (!Object.hasOwn(input, 'enabled')) return fallback;
  if (typeof input.enabled !== 'boolean') {
    fieldErrors.push({ path: 'body.enabled', message: GENERIC_TYPE_MESSAGE });
    return fallback;
  }
  return input.enabled;
}

export function validateCreateFields(
  input: Record<string, unknown>,
  fieldErrors: RoleFieldError[],
): CreateRoleValues | null {
  const name = validateRoleName(input.name);
  if (!name.ok) fieldErrors.push({ path: 'body.name', message: name.message });
  const prompt = validateSystemPrompt(input.systemPrompt);
  if (!prompt.ok) fieldErrors.push({ path: 'body.systemPrompt', message: prompt.message });
  const model = validateModelOverride(
    Object.hasOwn(input, 'modelOverride') ? input.modelOverride : null,
  );
  if (!model.ok) fieldErrors.push({ path: 'body.modelOverride', message: model.message });
  const tools = validateToolPolicy(Object.hasOwn(input, 'toolPolicy') ? input.toolPolicy : []);
  if (!tools.ok) fieldErrors.push({ path: 'body.toolPolicy', message: tools.message });
  const budget = Object.hasOwn(input, 'budgetPolicy')
    ? validateBudgetPolicy(input.budgetPolicy)
    : ({ ok: true, value: {} } as const);
  if (!budget.ok) fieldErrors.push({ path: 'body.budgetPolicy', message: budget.message });
  const enabled = collectEnabled(input, fieldErrors, true);
  if (fieldErrors.length > 0) return null;
  if (!name.ok || !prompt.ok || !model.ok || !tools.ok || !budget.ok) return null;
  return {
    name: name.value,
    systemPrompt: prompt.value,
    modelOverride: model.value,
    toolPolicy: tools.value,
    budgetPolicy: budget.value,
    enabled,
  };
}

export function parseCreateInput(
  input: unknown,
): { ok: true; values: CreateRoleValues } | { ok: false; result: RoleServiceResult } {
  if (!isPlainObject(input)) {
    return {
      ok: false,
      result: failValidation([{ path: 'body', message: GENERIC_TYPE_MESSAGE }]),
    };
  }
  if (hasUnknownKey(input, CREATE_KEYS)) {
    return { ok: false, result: failValidation([{ path: 'body', message: '不支持的字段' }]) };
  }
  // 字段校验先行（422）；可见性残留与内置/名称冲突按 store 内顺序判定（批次 9 F10 #2）。
  const fieldErrors: RoleFieldError[] = [];
  const values = validateCreateFields(input, fieldErrors);
  if (fieldErrors.length > 0) return { ok: false, result: failValidation(fieldErrors) };
  if (values === null) {
    return {
      ok: false,
      result: failValidation([{ path: 'body', message: GENERIC_TYPE_MESSAGE }]),
    };
  }
  return { ok: true, values };
}

function applyUpdateFields(
  input: Record<string, unknown>,
  update: UpdateRoleValues,
  fieldErrors: RoleFieldError[],
): void {
  if (Object.hasOwn(input, 'name') && input.name !== undefined) {
    const checked = validateRoleName(input.name);
    if (!checked.ok) fieldErrors.push({ path: 'body.name', message: checked.message });
    else update.name = checked.value;
  }
  if (Object.hasOwn(input, 'systemPrompt') && input.systemPrompt !== undefined) {
    const checked = validateSystemPrompt(input.systemPrompt);
    if (!checked.ok) fieldErrors.push({ path: 'body.systemPrompt', message: checked.message });
    else update.systemPrompt = checked.value;
  }
  if (Object.hasOwn(input, 'modelOverride') && input.modelOverride !== undefined) {
    const checked = validateModelOverride(input.modelOverride);
    if (!checked.ok) fieldErrors.push({ path: 'body.modelOverride', message: checked.message });
    else update.modelOverride = checked.value;
  }
  if (Object.hasOwn(input, 'toolPolicy') && input.toolPolicy !== undefined) {
    const checked = validateToolPolicy(input.toolPolicy);
    if (!checked.ok) fieldErrors.push({ path: 'body.toolPolicy', message: checked.message });
    else update.toolPolicy = checked.value;
  }
  if (Object.hasOwn(input, 'budgetPolicy') && input.budgetPolicy !== undefined) {
    const checked = validateBudgetPolicy(input.budgetPolicy);
    if (!checked.ok) fieldErrors.push({ path: 'body.budgetPolicy', message: checked.message });
    else update.budgetPolicy = checked.value;
  }
  if (Object.hasOwn(input, 'enabled')) {
    if (typeof input.enabled !== 'boolean') {
      fieldErrors.push({ path: 'body.enabled', message: GENERIC_TYPE_MESSAGE });
    } else {
      update.enabled = input.enabled;
    }
  }
}

export function parseUpdateInput(
  input: unknown,
): { ok: true; update: UpdateRoleValues } | { ok: false; result: RoleServiceResult } {
  if (!isPlainObject(input)) {
    return {
      ok: false,
      result: failValidation([{ path: 'body', message: GENERIC_TYPE_MESSAGE }]),
    };
  }
  if (hasUnknownKey(input, UPDATE_KEYS)) {
    return { ok: false, result: failValidation([{ path: 'body', message: '不支持的字段' }]) };
  }
  const expected = input.expectedRevision;
  if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 1) {
    return {
      ok: false,
      result: failValidation([{ path: 'body.expectedRevision', message: GENERIC_TYPE_MESSAGE }]),
    };
  }
  const keys = ['name', 'systemPrompt', 'modelOverride', 'toolPolicy', 'budgetPolicy', 'enabled'];
  const provided = keys.filter((key) => Object.hasOwn(input, key) && input[key] !== undefined);
  if (provided.length === 0) {
    return {
      ok: false,
      result: {
        ok: false,
        status: 422,
        code: 'validation_failed',
        message: ROLE_MESSAGES.noChanges,
      },
    };
  }
  // 字段校验先行（422）；内置改名 / 名称冲突 / 可见性残留按 store 内顺序判定（批次 9 F10 #2）。
  const fieldErrors: RoleFieldError[] = [];
  const update: UpdateRoleValues = { expectedRevision: expected };
  applyUpdateFields(input, update, fieldErrors);
  if (fieldErrors.length > 0) return { ok: false, result: failValidation(fieldErrors) };
  return { ok: true, update };
}
