import type { ResourceView } from '@/lib/contracts/generated';
import { ApiError, errorMessage } from '@/lib/errors';
import type { EditorField, EditorFieldErrors } from './editor-schema';

export const CONFLICT_LOADING_MESSAGE = '正在读取服务端最新状态…';
export const CONFLICT_LOAD_ERROR_PREFIX = '读取服务端最新状态失败：';
export const CONFLICT_SAVE_ERROR_PREFIX = '保存失败：';
export const CONFLICT_SERVER_DELETED_MESSAGE = '资源已被删除，无法覆盖保存，请返回列表。';
export const CONFLICT_WARNING_MESSAGE =
  '覆盖保存会丢弃服务端的新修改；重新加载会丢弃你当前的未保存修改。';

const EDITOR_FIELDS: readonly (EditorField | 'slug' | 'content')[] = [
  'name',
  'description',
  'sourceUrl',
  'sourceAutoUpdate',
  'sourceIntervalMinutes',
  'interval',
  'behavior',
  'format',
  'enabled',
  'slug',
  'content',
];

/** 409/412 表示资源 revision 已变化（服务端 CAS 冲突）。 */
export function isConflictError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 409 || error.status === 412);
}

/** 读取服务端最新状态失败：404 表示资源已删除，其余给出可读错误。 */
export function conflictLoadError(error: unknown): { deleted: boolean; message: string | null } {
  if (error instanceof ApiError && error.status === 404) {
    return { deleted: true, message: null };
  }
  return { deleted: false, message: errorMessage(error) };
}

/** 把服务端 422 字段路径（`body.name` 等）映射为通用编辑器字段错误。 */
export function mapConflictFieldErrors(error: unknown): EditorFieldErrors {
  if (!(error instanceof ApiError)) return {};
  const result: EditorFieldErrors = {};
  for (const item of error.fieldErrors) {
    const key = String(item.path || '').replace(/^body\./, '') as EditorField | 'slug' | 'content';
    if (EDITOR_FIELDS.includes(key) && item.message && !result[key]) result[key] = item.message;
  }
  return result;
}

/** 覆盖保存期间服务端再次变化时的警告文案。 */
export function reconflictedMessage(from: number, to: number): string {
  return `服务端在你确认期间再次更新（修订号 ${from} → ${to}），尚未覆盖。请确认最新版本后重试。`;
}

/** 弹窗只展示安全摘要白名单字段，不渲染正文/密钥/token。 */
export function serverResourceSummary(resource: ResourceView | null): {
  revision: number | null;
  name: string | null;
  updatedAt: string | null;
  enabled: boolean | null;
} {
  if (!resource) return { revision: null, name: null, updatedAt: null, enabled: null };
  return {
    revision: resource.revision,
    name: resource.name || '—',
    updatedAt: resource.updatedAt || null,
    enabled: resource.enabled !== false,
  };
}
