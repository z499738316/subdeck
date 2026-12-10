/*
 * 整包配置的顶层设置与最终规则归一化。
 * 设置只接受白名单字段，非法值直接报字段错误；previous.settings 的值不校验直接沿用。
 */
import {
  defaultProfileSettings,
  PROFILE_BUILTIN_POLICIES,
  PROFILE_DEFAULT_FINAL,
  PROFILE_SETTING_ORDER,
  PROFILE_SETTINGS,
} from '../constants.js';
import type { ProfileAddError, ProfileReporter, ProfileSettings } from '../constants.js';
import { normalizeBoolean, normalizePort } from './parse.js';

function applySetting(
  settings: ProfileSettings,
  rawSettings: Record<string, unknown>,
  key: string,
  addError: ProfileAddError,
): void {
  const spec = PROFILE_SETTINGS[key];
  if (spec.type === 'port') {
    const port = normalizePort(rawSettings[key]);
    if (port === null) {
      addError(`settings.${key}`, `${key} 必须是 1–65535 的整数`);
    } else {
      settings[key] = port;
    }
  } else if (spec.type === 'bool') {
    const value = normalizeBoolean(rawSettings[key], null);
    if (value === null) {
      addError(`settings.${key}`, `${key} 必须是布尔值`);
    } else {
      settings[key] = value;
    }
  } else if (spec.type === 'enum') {
    const value = String(rawSettings[key] ?? '').trim();
    if (!spec.values.includes(value)) {
      addError(`settings.${key}`, `${key} 必须是 ${spec.values.join(' / ')}`);
    } else {
      settings[key] = value;
    }
  }
}

export function normalizeSettings(
  raw: Record<string, unknown>,
  before: Record<string, unknown>,
  { addError }: ProfileReporter,
): ProfileSettings {
  const rawSettings: Record<string, unknown> =
    raw.settings && typeof raw.settings === 'object' && !Array.isArray(raw.settings)
      ? (raw.settings as Record<string, unknown>) // 边界：object+非数组守卫后的本次 settings
      : {};
  const previousSettings: ProfileSettings =
    before.settings && typeof before.settings === 'object' && !Array.isArray(before.settings)
      ? (before.settings as ProfileSettings) // 边界：object+非数组守卫后的 previous settings，值不校验直接沿用
      : {};
  const settings: ProfileSettings = { ...defaultProfileSettings() };
  for (const key of PROFILE_SETTING_ORDER) {
    if (previousSettings[key] !== undefined) settings[key] = previousSettings[key];
  }
  for (const key of PROFILE_SETTING_ORDER) {
    if (rawSettings[key] === undefined) continue;
    applySetting(settings, rawSettings, key, addError);
  }
  const normalizedSettings: ProfileSettings = {};
  for (const key of PROFILE_SETTING_ORDER) normalizedSettings[key] = settings[key];
  return normalizedSettings;
}

export function normalizeFinal(
  rawFinal: unknown,
  groupNames: Set<string>,
  { addError, addWarning }: ProfileReporter,
): string {
  let final: string;
  if (rawFinal === undefined || rawFinal === null || String(rawFinal).trim() === '') {
    final = groupNames.has(PROFILE_DEFAULT_FINAL) ? PROFILE_DEFAULT_FINAL : 'DIRECT';
    if (!groupNames.has(PROFILE_DEFAULT_FINAL)) {
      addWarning('未找到 PROXY 策略组，最终规则已回退 DIRECT');
    }
  } else {
    final = String(rawFinal).trim();
    if (!PROFILE_BUILTIN_POLICIES.includes(final) && !groupNames.has(final)) {
      addError('final', '最终规则必须选择 DIRECT、REJECT 或已存在的策略组');
      final = 'DIRECT';
    }
  }
  return final;
}
