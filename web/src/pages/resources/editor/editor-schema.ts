import type { JsonObject, ResourceBehavior, ResourceDetail, ResourceFormat } from '@/lib/api-types';

export interface EditorForm {
  name: string;
  description: string;
  sourceUrl: string;
  sourceAutoUpdate: boolean;
  sourceIntervalMinutes: number;
  interval: number;
  behavior: ResourceBehavior;
  format: ResourceFormat;
  enabled: boolean;
}

export type EditorField = keyof EditorForm;
export type EditorFieldErrors = Partial<Record<EditorField, string>>;

export type TokenAction = { kind: 'keep' } | { kind: 'clear' } | { kind: 'set'; value: string };

export interface EditorSaveOptions {
  patch?: Partial<EditorForm>;
  tokenAction?: TokenAction;
  force?: boolean;
}

const MIN_SOURCE_INTERVAL_MINUTES = 5;
const MAX_SOURCE_INTERVAL_MINUTES = 43200;
const MIN_PULL_INTERVAL_SECONDS = 60;
const MAX_PULL_INTERVAL_SECONDS = 30 * 24 * 3600;

export function formFromResource(resource: ResourceDetail): EditorForm {
  return {
    name: resource.name,
    description: resource.description || '',
    sourceUrl: resource.sourceUrl || '',
    sourceAutoUpdate: resource.sourceAutoUpdate !== false,
    sourceIntervalMinutes: Math.max(
      MIN_SOURCE_INTERVAL_MINUTES,
      Math.round((Number(resource.sourceInterval) || 3600) / 60),
    ),
    interval: Number(resource.interval) || 86400,
    behavior: (resource.behavior as ResourceBehavior) || 'classical',
    format: (resource.format as ResourceFormat) || 'text',
    enabled: resource.enabled !== false,
  };
}

export function mergeForm(form: EditorForm, patch?: Partial<EditorForm>): EditorForm {
  return patch ? { ...form, ...patch } : form;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password
    );
  } catch {
    return false;
  }
}

export function validateEditorForm(form: EditorForm): EditorFieldErrors {
  const errors: EditorFieldErrors = {};
  const name = form.name.trim();
  if (!name) errors.name = '名称不能为空';
  else if (name.length > 80) errors.name = '名称不能超过 80 个字符';
  if ((form.description || '').length > 500) errors.description = '描述不能超过 500 个字符';
  const sourceUrl = form.sourceUrl.trim();
  if (sourceUrl && sourceUrl.length > 2048) errors.sourceUrl = '来源地址不能超过 2048 个字符';
  else if (sourceUrl && !isHttpUrl(sourceUrl)) {
    errors.sourceUrl = '来源地址必须是 http(s)，且不能包含用户名或密码';
  }
  if (
    !Number.isInteger(form.sourceIntervalMinutes) ||
    form.sourceIntervalMinutes < MIN_SOURCE_INTERVAL_MINUTES ||
    form.sourceIntervalMinutes > MAX_SOURCE_INTERVAL_MINUTES
  ) {
    errors.sourceIntervalMinutes = '自动更新间隔需在 5–43200 分钟之间';
  }
  if (
    !Number.isInteger(form.interval) ||
    form.interval < MIN_PULL_INTERVAL_SECONDS ||
    form.interval > MAX_PULL_INTERVAL_SECONDS
  ) {
    errors.interval = '拉取间隔需在 60–2592000 秒之间';
  }
  return errors;
}

export function tokenErrorMessage(value: string): string | null {
  const token = value.trim();
  if (!token) return '请输入新的访问密钥';
  if (token.length < 6) return '访问密钥至少需要 6 个字符';
  if (/\s/.test(token)) return '访问密钥不能包含空白字符';
  return null;
}

/**
 * D-1：后端没有独立的启用字段，密钥存在与否就是唯一保护开关。
 * 开关打开时必须已有已存密钥或填写新密钥，否则阻止保存，避免静默保存为未保护。
 */
export function tokenEnabledError({
  enabled,
  hasStored,
  newToken,
  rotating,
}: {
  enabled: boolean;
  hasStored: boolean;
  newToken: string;
  rotating: boolean;
}): string | null {
  if (!enabled) return null;
  if (newToken.trim()) return tokenErrorMessage(newToken);
  if (rotating) return '请输入新的访问密钥';
  if (!hasStored) return '已启用访问密钥，请填写密钥或关闭开关';
  return null;
}

export function buildUpdatePayload({
  resource,
  form,
  content,
  tokenAction = { kind: 'keep' },
  force,
}: {
  resource: ResourceDetail;
  form: EditorForm;
  content: string;
  tokenAction?: TokenAction;
  force?: boolean;
}): JsonObject {
  const payload: JsonObject = {
    revision: resource.revision,
    name: form.name.trim(),
    description: form.description,
    sourceUrl: form.sourceUrl.trim(),
    sourceAutoUpdate: form.sourceAutoUpdate,
    sourceInterval: form.sourceIntervalMinutes * 60,
    interval: form.interval,
    behavior: form.behavior,
    format: form.format,
    enabled: form.enabled,
    content,
  };
  if (force) payload.force = true;
  if (tokenAction.kind === 'clear') payload.accessToken = '';
  if (tokenAction.kind === 'set') payload.accessToken = tokenAction.value.trim();
  return payload;
}

export function isEditorDirty(
  form: EditorForm,
  resource: ResourceDetail,
  content: string,
): boolean {
  const base = formFromResource(resource);
  const keys = Object.keys(base) as EditorField[];
  return keys.some((key) => form[key] !== base[key]) || content !== (resource.content ?? '');
}

export function tokenActionFor(
  enabled: boolean,
  hasStored: boolean,
  newToken: string,
): TokenAction {
  if (!enabled) return hasStored ? { kind: 'clear' } : { kind: 'keep' };
  return newToken.trim() ? { kind: 'set', value: newToken.trim() } : { kind: 'keep' };
}
