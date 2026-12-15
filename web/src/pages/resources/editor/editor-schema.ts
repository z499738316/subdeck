import type { JsonObject } from '@/lib/types';
import type { ResourceBehavior } from '@/lib/types';
import type { ResourceView } from '@/lib/contracts/generated';
import type { ResourceFormat } from '@/lib/types';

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
export type EditorFieldErrors = Partial<Record<EditorField | 'slug' | 'content', string>>;

export interface EditorSaveOptions {
  patch?: Partial<EditorForm>;
  force?: boolean;
}

const MIN_SOURCE_INTERVAL_MINUTES = 5;
const MAX_SOURCE_INTERVAL_MINUTES = 43200;
const DEFAULT_SOURCE_INTERVAL_MINUTES = 360;
const MIN_PULL_INTERVAL_SECONDS = 60;
const MAX_PULL_INTERVAL_SECONDS = 30 * 24 * 3600;

function sourceIntervalMinutesOf(value: unknown): number {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_SOURCE_INTERVAL_MINUTES;
  const minutes = Math.round(seconds / 60);
  if (minutes < MIN_SOURCE_INTERVAL_MINUTES || minutes > MAX_SOURCE_INTERVAL_MINUTES) {
    return DEFAULT_SOURCE_INTERVAL_MINUTES;
  }
  return minutes;
}

export function formFromResource(resource: ResourceView): EditorForm {
  return {
    name: resource.name,
    description: resource.description || '',
    sourceUrl: resource.sourceUrl || '',
    sourceAutoUpdate: resource.sourceAutoUpdate !== false,
    sourceIntervalMinutes: sourceIntervalMinutesOf(resource.sourceInterval),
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

export function buildUpdatePayload({
  form,
  content,
}: {
  /** 3.0 兼容保留：修订号通过 ETag/If-Match 传递，不再写入请求体。 */
  resource?: ResourceView;
  form: EditorForm;
  content: string;
  force?: boolean;
}): JsonObject {
  const payload: JsonObject = {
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
  return payload;
}

export function isEditorDirty(form: EditorForm, resource: ResourceView, content: string): boolean {
  const base = formFromResource(resource);
  const keys = Object.keys(base) as EditorField[];
  return keys.some((key) => form[key] !== base[key]) || content !== (resource.content ?? '');
}
