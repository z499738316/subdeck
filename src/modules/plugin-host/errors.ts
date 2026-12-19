/* L2 插件宿主错误：安全枚举类别 → HTTP 状态与固定中文文案，不回显内部路径/堆栈。 */
import { HttpError } from '../../infra/errors.js';
import { ERROR_LABELS } from './types.js';
import type { PluginErrorCategory } from './types.js';

export const ERROR_STATUS: Readonly<Record<PluginErrorCategory, number>> = Object.freeze({
  invalid_package: 422,
  manifest_invalid: 422,
  incompatible: 422,
  already_installed: 409,
  version_not_higher: 422,
  dependency_install_failed: 422,
  download_failed: 502,
  start_timeout: 500,
  health_failed: 500,
  crash: 500,
  memory_limit: 500,
  config_required: 422,
  config_invalid: 422,
  data_migration_failed: 500,
  snapshot_failed: 500,
  plugin_busy: 409,
  invalid_state: 409,
  not_ready: 503,
  permission_denied: 403,
  network_denied: 403,
  rate_limited: 429,
  revision_conflict: 409,
  already_exists: 409,
  engine_unavailable: 503,
  not_found: 404,
  version_missing: 409,
  unsupported: 422,
  internal: 500,
});

const EXTRA_STATUS: Readonly<Record<string, number>> = Object.freeze({
  confirmation_required: 409,
  data_loss_confirmation: 409,
  invalid_params: 422,
  invalid_token: 401,
});

export const ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  ...ERROR_LABELS,
  confirmation_required: '需要确认数据丢失风险',
  data_loss_confirmation: '需要确认数据丢失风险',
  invalid_params: '参数不合法',
  invalid_token: '插件访问令牌无效',
  config_validation_failed: '配置校验失败',
});

export interface FieldError {
  path: string;
  message: string;
}

export interface PluginErrorExtra {
  fieldErrors?: FieldError[];
  details?: Record<string, unknown>;
  retryAfterSeconds?: number;
}

export function statusOfCategory(category: string): number {
  if (EXTRA_STATUS[category] !== undefined) return EXTRA_STATUS[category];
  return ERROR_STATUS[category as PluginErrorCategory] ?? 500;
}

export function messageOfCategory(category: string): string {
  return ERROR_MESSAGES[category] || '操作失败';
}

/** 构造带安全类别 code 的 HttpError；5xx 类别的对外 message 固定为类别中文。 */
export function pluginError(
  category:
    | PluginErrorCategory
    | 'confirmation_required'
    | 'data_loss_confirmation'
    | 'invalid_params'
    | 'invalid_token',
  options: { message?: string; fieldErrors?: FieldError[]; details?: Record<string, unknown> } = {},
) {
  const status = statusOfCategory(category);
  const fallback = messageOfCategory(category);
  const message =
    status >= 500 ? fallback : String(options.message || fallback).slice(0, 200) || fallback;
  return new HttpError(status, message, {
    code: category,
    fieldErrors: options.fieldErrors,
    details: options.details,
  });
}

export function fieldError(path: string, message: string): FieldError {
  return { path, message: String(message).slice(0, 200) };
}

export function validationFailure(fieldErrors: FieldError[], category: PluginErrorCategory) {
  return pluginError(category, { fieldErrors });
}

export function safeErrorMessage(category: string): string {
  return messageOfCategory(category);
}
