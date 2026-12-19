import type { PluginHostConfigField, PluginHostConfigResponse } from '@/lib/contracts/generated';
import { ApiError } from '@/lib/errors';

export type ConfigValue = string | number | boolean | string[] | undefined;
export type PasswordState = { mode: 'keep' | 'edit' | 'clear'; value: string };

export interface ConfigDraft {
  values: Record<string, ConfigValue>;
  passwords: Record<string, PasswordState>;
}

export function initialDraft(data: PluginHostConfigResponse['data']): ConfigDraft {
  const secrets = data.secrets as unknown as Record<string, { isSet: boolean }>;
  const values: Record<string, ConfigValue> = {};
  const passwords: Record<string, PasswordState> = {};
  for (const field of data.schema) {
    if (field.type === 'password') {
      const isSet = Boolean(secrets[field.key]?.isSet);
      passwords[field.key] = { mode: isSet ? 'keep' : 'edit', value: '' };
    } else if (field.type === 'boolean') {
      values[field.key] = Boolean(data.values[field.key] ?? field.default ?? false);
    } else if (field.type === 'number') {
      values[field.key] = data.values[field.key] as number | undefined;
    } else if (field.type === 'list') {
      values[field.key] = Array.isArray(data.values[field.key])
        ? [...(data.values[field.key] as string[])]
        : Array.isArray(field.default)
          ? [...(field.default as string[])]
          : [];
    } else {
      const current = data.values[field.key] ?? field.default;
      values[field.key] = current === undefined || current === null ? '' : String(current);
    }
  }
  return { values, passwords };
}

export function buildSubmitValues(
  schema: PluginHostConfigField[],
  draft: ConfigDraft,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of schema) {
    if (field.type === 'password') {
      const state = draft.passwords[field.key];
      if (!state) continue;
      if (state.mode === 'clear') out[field.key] = null;
      else if (state.mode === 'edit' && state.value !== '') out[field.key] = state.value;
      continue;
    }
    const value = draft.values[field.key];
    if (field.type === 'number') {
      if (value === undefined || value === ('' as unknown)) continue;
      out[field.key] = value;
    } else if (field.type === 'list') {
      out[field.key] = ((value as string[]) || []).map((item) => item.trim()).filter(Boolean);
    } else if (field.type === 'boolean') {
      out[field.key] = Boolean(value);
    } else if (value !== undefined && value !== '') {
      out[field.key] = value;
    }
  }
  return out;
}

export function fieldErrorsOf(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError)) return {};
  const out: Record<string, string> = {};
  for (const item of error.fieldErrors) {
    const key = item.path.split('.').pop() || '';
    if (key) out[key] = item.message;
  }
  return out;
}
