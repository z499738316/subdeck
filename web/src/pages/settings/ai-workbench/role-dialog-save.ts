/**
 * 角色保存请求与错误归类（Phase 4 批 5，02-ui §4.2）：422 fieldErrors 按顶层字段映射、
 * 409 名称重复 / 可见性残留 / 最后启用 / revision 冲突、404 关闭、429 与其余固定文案。
 */
import { aiWorkbenchConfigApi } from '@/lib/api/ai-workbench';
import { apiErrorInfo } from './role-errors';
import {
  buildRoleCreateBody,
  buildRoleUpdateBody,
  mapFieldErrors,
  type RoleFormErrors,
  type RoleFormValues,
} from './role-form';
import type { RoleDialogMode } from './role-dialog-types';

export type SaveOutcome =
  | { kind: 'done'; message: string }
  | { kind: 'field'; fields: RoleFormErrors; top: string | null }
  | { kind: 'conflict'; message: string }
  | { kind: 'top'; message: string };

/** 执行创建 / 更新请求，把异常统一归类为 SaveOutcome（不抛出）。 */
export async function executeRoleSave(
  mode: RoleDialogMode,
  values: RoleFormValues,
  expectedRevision: number,
): Promise<SaveOutcome> {
  try {
    if (mode.kind === 'create') {
      await aiWorkbenchConfigApi.roleCreate(buildRoleCreateBody(values));
      return { kind: 'done', message: '角色保存成功' };
    }
    const response = await aiWorkbenchConfigApi.roleUpdate(
      mode.role.id,
      buildRoleUpdateBody(mode.role, values, expectedRevision),
    );
    const revision = response?.data?.revision;
    const unchanged = typeof revision === 'number' && revision === expectedRevision;
    return { kind: 'done', message: unchanged ? '角色没有变化' : '角色保存成功' };
  } catch (error) {
    return classifySaveError(error);
  }
}

function classifySaveError(error: unknown): SaveOutcome {
  const info = apiErrorInfo(error);
  if (info.status === 404) return { kind: 'done', message: '角色不存在' };
  if (info.status === 422) return classifyValidationError(info);
  if (info.status === 409) return classifyConflictError(info);
  if (info.status === 429) return { kind: 'top', message: '保存太频繁，稍后再试' };
  return { kind: 'top', message: '保存失败，稍后再试' };
}

function classifyValidationError(info: ReturnType<typeof apiErrorInfo>): SaveOutcome {
  if (info.fieldErrors && info.fieldErrors.length > 0) {
    const mapped = mapFieldErrors(info.fieldErrors);
    if (Object.keys(mapped.fields).length > 0) {
      return { kind: 'field', fields: mapped.fields, top: mapped.top };
    }
    return { kind: 'top', message: mapped.top ?? info.message ?? '保存失败，稍后再试' };
  }
  return { kind: 'top', message: info.message ?? '保存失败，稍后再试' };
}

function classifyConflictError(info: ReturnType<typeof apiErrorInfo>): SaveOutcome {
  if (info.code === 'agent_name_conflict') {
    return { kind: 'field', fields: { name: '角色名称已被使用' }, top: null };
  }
  if (info.code === 'agent_visibility_residue') {
    return {
      kind: 'field',
      fields: { name: '该名称仍有能力可见性残留，请先在能力面板清理' },
      top: null,
    };
  }
  if (info.code === 'agent_last_enabled') {
    return { kind: 'field', fields: { enabled: '至少保留一个启用的角色' }, top: null };
  }
  if (info.code === 'revision_conflict') {
    return {
      kind: 'conflict',
      message: info.message || '角色在此期间被修改，请刷新后重试',
    };
  }
  return { kind: 'top', message: '保存失败，稍后再试' };
}
