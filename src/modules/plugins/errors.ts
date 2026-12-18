/*
 * 插件域固定错误（状态码 + 安全错误码 + 固定中文文案；不含内部路径/值）。
 */
import { HttpError } from '../../infra/errors.js';

export function pluginNotFoundError(): HttpError {
  return new HttpError(404, '插件不存在', { code: 'plugin_not_found' });
}

export function pluginExistsError(): HttpError {
  return new HttpError(409, '同 ID 插件已存在', { code: 'plugin_exists' });
}

export function pluginLimitError(): HttpError {
  return new HttpError(409, '插件数量达到 20 个上限', { code: 'plugin_limit_reached' });
}

export function pluginAggregateConflictError(): HttpError {
  return new HttpError(409, '所选聚合已绑定其他插件', { code: 'plugin_aggregate_conflict' });
}

export function pluginNoBindingsError(): HttpError {
  return new HttpError(409, '先绑定至少一个规则聚合再启用', { code: 'plugin_no_bindings' });
}

export function pluginValidationError(path: string, message: string): HttpError {
  return new HttpError(422, '插件参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path, message }],
  });
}
