/**
 * 角色表单纯逻辑（Phase 4 批 5，02-ui §3.1.2 / §5.2）：初始值、脏检查、客户端
 * 零请求拦截（必填 / 长度 / 纯数字名 / 预算范围）、请求体构造与后端 fieldErrors 映射。
 */
import { BUDGET_FIELDS } from '@/lib/ai-workbench-labels';
import type {
  AiWorkbenchRoleCreateRequest,
  AiWorkbenchRoleItem,
  AiWorkbenchRoleUpdateRequest,
} from '@/lib/contracts/generated';
import type { BudgetKey, BudgetValues } from './role-budget-field';

export interface RoleFormValues {
  name: string;
  modelOverride: string;
  systemPrompt: string;
  toolPolicy: string[];
  budget: BudgetValues;
  enabled: boolean;
}

export interface RoleFormErrors {
  name?: string;
  systemPrompt?: string;
  modelOverride?: string;
  toolPolicy?: string;
  budgetPolicy?: string;
  enabled?: string;
}

const PURE_NUMERIC = /^[1-9][0-9]{0,11}$/;

function budgetInputOf(policy: Record<string, unknown> | undefined): BudgetValues {
  const out = {} as BudgetValues;
  for (const field of BUDGET_FIELDS) {
    const value = policy?.[field.key];
    out[field.key] = typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
  }
  return out;
}

export function initialRoleValues(role: AiWorkbenchRoleItem | null): RoleFormValues {
  return {
    name: role?.name ?? '',
    modelOverride: role?.modelOverride ?? '',
    systemPrompt: role?.systemPrompt ?? '',
    toolPolicy: [...(role?.toolPolicy ?? [])],
    budget: budgetInputOf(role?.budgetPolicy),
    enabled: role?.enabled ?? true,
  };
}

function sameStringSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((item, index) => item === right[index]);
}

export function isRoleFormDirty(initial: RoleFormValues, values: RoleFormValues): boolean {
  if (initial.name !== values.name) return true;
  if (initial.modelOverride !== values.modelOverride) return true;
  if (initial.systemPrompt !== values.systemPrompt) return true;
  if (initial.enabled !== values.enabled) return true;
  if (!sameStringSet(initial.toolPolicy, values.toolPolicy)) return true;
  return BUDGET_FIELDS.some((field) => initial.budget[field.key] !== values.budget[field.key]);
}

export function validateRoleForm(values: RoleFormValues, builtin: boolean): RoleFormErrors {
  const errors: RoleFormErrors = {};
  if (!builtin) {
    const name = values.name.trim();
    const length = Array.from(name).length;
    if (length < 2 || length > 64) errors.name = '角色名称需为 2–64 个字符';
    else if (PURE_NUMERIC.test(name)) errors.name = '角色名称不能是纯数字编号';
  }
  const promptLength = Array.from(values.systemPrompt).length;
  if (promptLength < 1 || promptLength > 8000) errors.systemPrompt = '提示词长度需在 1–8000 个字符';
  for (const field of BUDGET_FIELDS) {
    const raw = values.budget[field.key].trim();
    if (raw === '') continue;
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || value < field.min || value > field.max) {
      errors.budgetPolicy = '预算参数超出允许范围';
      break;
    }
  }
  return errors;
}

function budgetPatchOf(
  initialPolicy: Record<string, unknown>,
  budget: BudgetValues,
): Record<string, number | null> {
  const patch: Record<string, number | null> = {};
  for (const field of BUDGET_FIELDS) {
    const raw = budget[field.key].trim();
    const original =
      typeof initialPolicy[field.key] === 'number' ? (initialPolicy[field.key] as number) : null;
    if (raw === '') {
      if (original !== null) patch[field.key] = null;
      continue;
    }
    const value = Number(raw);
    if (original !== value) patch[field.key] = value;
  }
  return patch;
}

function modelValueOf(raw: string): string | null {
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

export function buildRoleCreateBody(values: RoleFormValues): AiWorkbenchRoleCreateRequest {
  const budgetPolicy = budgetPatchOf({}, values.budget);
  return {
    name: values.name.trim(),
    systemPrompt: values.systemPrompt,
    modelOverride: modelValueOf(values.modelOverride),
    toolPolicy: values.toolPolicy,
    ...(Object.keys(budgetPolicy).length > 0 ? { budgetPolicy } : {}),
    enabled: values.enabled,
  };
}

export function buildRoleUpdateBody(
  role: AiWorkbenchRoleItem,
  values: RoleFormValues,
  expectedRevision: number,
): AiWorkbenchRoleUpdateRequest {
  const body: AiWorkbenchRoleUpdateRequest = { expectedRevision };
  if (!role.builtin) {
    const name = values.name.trim();
    if (name !== role.name) body.name = name;
  }
  if (values.systemPrompt !== role.systemPrompt) body.systemPrompt = values.systemPrompt;
  const model = modelValueOf(values.modelOverride);
  if (model !== (role.modelOverride ?? null)) body.modelOverride = model;
  if (!sameStringSet(values.toolPolicy, role.toolPolicy)) body.toolPolicy = values.toolPolicy;
  const budgetPolicy = budgetPatchOf(role.budgetPolicy, values.budget);
  if (Object.keys(budgetPolicy).length > 0) body.budgetPolicy = budgetPolicy;
  if (values.enabled !== role.enabled) body.enabled = values.enabled;
  if (Object.keys(body).length === 1) body.systemPrompt = values.systemPrompt;
  return body;
}

const FIELD_BY_PATH: Record<string, keyof RoleFormErrors> = {
  name: 'name',
  systemPrompt: 'systemPrompt',
  modelOverride: 'modelOverride',
  toolPolicy: 'toolPolicy',
  budgetPolicy: 'budgetPolicy',
  enabled: 'enabled',
};

export function mapFieldErrors(fieldErrors: Array<{ path: string; message: string }>): {
  fields: RoleFormErrors;
  top: string | null;
} {
  const fields: RoleFormErrors = {};
  let top: string | null = null;
  for (const item of fieldErrors) {
    const path = item.path.startsWith('body.') ? item.path.slice('body.'.length) : item.path;
    const head = path.split('.')[0];
    const key = FIELD_BY_PATH[head];
    if (key !== undefined) {
      if (fields[key] === undefined) fields[key] = item.message;
    } else if (top === null) {
      top = item.message || null;
    }
  }
  return { fields, top };
}

export type { BudgetKey };
