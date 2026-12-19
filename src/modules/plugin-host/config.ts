/* L2 配置校验、密码字段处理与加解密（复用平台 AES-256-GCM / secret.key）。 */
import {
  decryptCiphertext,
  encryptCiphertext,
  inspectSecretKeyFile,
} from '../../platform/crypto.js';
import { pluginError, fieldError } from './errors.js';
import type { FieldError } from './errors.js';
import { configPatternMatches } from './manifest.js';
import type { ConfigField, PluginManifest } from './types.js';

export interface ConfigValidationResult {
  values: Record<string, unknown>;
  secrets: Record<string, string>;
  changedFields: string[];
  errors: FieldError[];
}

export interface StoredConfig {
  values: Record<string, unknown>;
  secrets: Record<string, string>;
}

export function loadSecretKey(keyPath: string): Buffer {
  const state = inspectSecretKeyFile(keyPath);
  if (!state.present || !state.valid) {
    throw pluginError('internal', { message: '配置密钥不可用' });
  }
  return state.key;
}

export function encryptConfig(key: Buffer, config: StoredConfig): string {
  return encryptCiphertext(key, JSON.stringify(config));
}

export function decryptConfig(key: Buffer, cipher: string | null | undefined): StoredConfig {
  if (!cipher) return { values: {}, secrets: {} };
  const plain = decryptCiphertext(key, cipher);
  if (plain === null) throw pluginError('internal', { message: '配置密文无法解密' });
  try {
    const parsed = JSON.parse(plain) as Partial<StoredConfig>;
    return {
      values: parsed.values && typeof parsed.values === 'object' ? parsed.values : {},
      secrets: parsed.secrets && typeof parsed.secrets === 'object' ? parsed.secrets : {},
    };
  } catch {
    throw pluginError('internal', { message: '配置密文格式非法' });
  }
}

function isMissing(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

function validateStringField(
  field: ConfigField,
  value: unknown,
  path: string,
  errors: FieldError[],
) {
  if (typeof value !== 'string') {
    errors.push(fieldError(path, '必须是字符串'));
    return;
  }
  if (value.length > 4096) errors.push(fieldError(path, '内容过长'));
  if (field.type === 'url' && value !== '') {
    try {
      const parsed = new URL(value);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        errors.push(fieldError(path, '必须是 http/https 地址'));
      }
      if (parsed.username || parsed.password) {
        errors.push(fieldError(path, '地址不能包含账号密码'));
      }
    } catch {
      errors.push(fieldError(path, '地址格式无效'));
    }
  }
  if (field.pattern && value !== '' && !configPatternMatches(field.pattern, value)) {
    errors.push(fieldError(path, '格式不符合要求'));
  }
}

function validateNumberField(
  field: ConfigField,
  value: unknown,
  path: string,
  errors: FieldError[],
) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    errors.push(fieldError(path, '必须是有限数值'));
    return;
  }
  if (field.min !== undefined && value < field.min) {
    errors.push(fieldError(path, `不能小于 ${field.min}`));
  }
  if (field.max !== undefined && value > field.max) {
    errors.push(fieldError(path, `不能大于 ${field.max}`));
  }
}

function validateListField(field: ConfigField, value: unknown, path: string, errors: FieldError[]) {
  if (!Array.isArray(value)) {
    errors.push(fieldError(path, '必须是字符串数组'));
    return;
  }
  if (value.length > 100) errors.push(fieldError(path, '最多 100 项'));
  for (const [index, item] of value.entries()) {
    if (typeof item !== 'string' || item.length > 200) {
      errors.push(fieldError(path, `第 ${index + 1} 项必须是 ≤200 字符的字符串`));
      break;
    }
  }
}

function validateSelectField(
  field: ConfigField,
  value: unknown,
  path: string,
  errors: FieldError[],
) {
  if (typeof value !== 'string' || !(field.options || []).some((item) => item.value === value)) {
    errors.push(fieldError(path, '选项无效'));
  }
}

function validateOneField(field: ConfigField, value: unknown, errors: FieldError[]): void {
  const path = `body.values.${field.key}`;
  if (isMissing(value)) {
    if (field.required) errors.push(fieldError(path, '必填项不能为空'));
    return;
  }
  if (field.type === 'number') return validateNumberField(field, value, path, errors);
  if (field.type === 'boolean') {
    if (typeof value !== 'boolean') errors.push(fieldError(path, '必须是布尔值'));
    return;
  }
  if (field.type === 'select') return validateSelectField(field, value, path, errors);
  if (field.type === 'list') return validateListField(field, value, path, errors);
  return validateStringField(field, value, path, errors);
}

export function applyDefaults(manifest: PluginManifest): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of manifest.configSchema) {
    if (field.type === 'password') continue;
    if (field.default !== undefined) values[field.key] = field.default;
    else if (field.type === 'boolean') values[field.key] = false;
    else if (field.type === 'list') values[field.key] = [];
  }
  return values;
}

function mergePasswordField(
  field: ConfigField,
  input: Record<string, unknown>,
  secrets: Record<string, string>,
  changedFields: string[],
  errors: FieldError[],
): void {
  if (!Object.prototype.hasOwnProperty.call(input, field.key)) return;
  const next = input[field.key];
  if (next === null) {
    if (Object.hasOwn(secrets, field.key)) {
      delete secrets[field.key];
      changedFields.push(field.key);
    }
    return;
  }
  if (typeof next === 'string' && next.length > 0) {
    if (next.length > 4096) errors.push(fieldError(`body.values.${field.key}`, '内容过长'));
    else {
      secrets[field.key] = next;
      changedFields.push(field.key);
    }
    return;
  }
  if (next !== '') {
    errors.push(fieldError(`body.values.${field.key}`, '密码字段需为字符串或 null'));
  }
}

function mergeValueField(
  field: ConfigField,
  input: Record<string, unknown>,
  current: StoredConfig,
  values: Record<string, unknown>,
  changedFields: string[],
  errors: FieldError[],
): void {
  if (!Object.prototype.hasOwnProperty.call(input, field.key)) {
    if (field.required && isMissing(values[field.key])) {
      errors.push(fieldError(`body.values.${field.key}`, '必填项不能为空'));
    }
    return;
  }
  const next = input[field.key];
  if (next === null && !field.required) {
    delete values[field.key];
    if (Object.hasOwn(current.values, field.key)) changedFields.push(field.key);
    return;
  }
  const before = JSON.stringify(current.values[field.key]);
  const updated = validateFieldForStore(field, next, errors);
  if (updated.present) {
    values[field.key] = updated.value;
    if (JSON.stringify(updated.value) !== before) changedFields.push(field.key);
  }
}

/** 校验并合并配置提交；密码字段省略=保留、null=清除、字符串=设置。 */
export function mergeConfigInput(
  manifest: PluginManifest,
  current: StoredConfig,
  rawValues: unknown,
  hasBody: boolean,
): ConfigValidationResult {
  const errors: FieldError[] = [];
  if (!hasBody) {
    errors.push(fieldError('body', '缺少 values'));
    return { values: {}, secrets: {}, changedFields: [], errors };
  }
  if (typeof rawValues !== 'object' || rawValues === null || Array.isArray(rawValues)) {
    errors.push(fieldError('body.values', 'values 必须是对象'));
    return { values: {}, secrets: {}, changedFields: [], errors };
  }
  const input = rawValues as Record<string, unknown>;
  const byKey = new Map(manifest.configSchema.map((field) => [field.key, field]));
  for (const key of Object.keys(input)) {
    if (!byKey.has(key)) errors.push(fieldError(`body.values.${key}`, '未知配置项'));
  }
  const values: Record<string, unknown> = { ...current.values };
  const secrets: Record<string, string> = { ...current.secrets };
  const changedFields: string[] = [];
  for (const field of manifest.configSchema) {
    if (field.type === 'password') {
      mergePasswordField(field, input, secrets, changedFields, errors);
    } else {
      mergeValueField(field, input, current, values, changedFields, errors);
    }
  }
  return { values, secrets, changedFields, errors };
}

function validateFieldForStore(
  field: ConfigField,
  value: unknown,
  errors: FieldError[],
): { present: boolean; value?: unknown } {
  const before = errors.length;
  validateOneField(field, value, errors);
  if (errors.length > before) return { present: false };
  return { present: true, value };
}

export function missingRequiredFields(manifest: PluginManifest, config: StoredConfig): string[] {
  const missing: string[] = [];
  for (const field of manifest.configSchema) {
    if (!field.required) continue;
    if (field.type === 'password') {
      if (!config.secrets[field.key]) missing.push(field.key);
    } else if (isMissing(config.values[field.key])) {
      missing.push(field.key);
    }
  }
  return missing;
}

export function mergedPluginConfig(config: StoredConfig): Record<string, unknown> {
  return { ...config.values, ...config.secrets };
}

export function configView(
  manifest: PluginManifest,
  config: StoredConfig,
): {
  schema: ConfigField[];
  values: Record<string, unknown>;
  secrets: Record<string, { isSet: boolean }>;
  configReload: 'restart' | 'live';
} {
  const secrets: Record<string, { isSet: boolean }> = {};
  for (const field of manifest.configSchema) {
    if (field.type === 'password')
      secrets[field.key] = { isSet: Boolean(config.secrets[field.key]) };
  }
  return {
    schema: manifest.configSchema,
    values: { ...config.values },
    secrets,
    configReload: manifest.configReload,
  };
}

export function secretValues(config: StoredConfig): string[] {
  return Object.values(config.secrets).filter(
    (value) => typeof value === 'string' && value.length >= 4,
  );
}

export function applySecretDefaults(manifest: PluginManifest, config: StoredConfig): StoredConfig {
  const values = { ...applyDefaults(manifest), ...config.values };
  const secrets = { ...config.secrets };
  return { values, secrets };
}
