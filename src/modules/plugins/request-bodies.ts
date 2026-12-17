/*
 * 管理操作请求体校验：enable（acknowledgeRisk 严格 true）、disable（空对象）、
 * bindings（aggregateIds 数字数组 ≤100 无重复）。所有错误 422 + 精确 fieldErrors。
 */
import { PLUGIN_MAX_BINDINGS } from './types.js';
import { throwPluginValidation } from './validation.js';
import type { PluginFieldError } from './validation.js';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function unknownKeys(
  body: Record<string, unknown>,
  allowed: ReadonlyArray<string>,
  errors: PluginFieldError[],
): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) errors.push({ path: `body.${key}`, message: '不支持的字段' });
  }
}

/** 启用/重新启用：必须显式 acknowledgeRisk === true（拒绝 "true"/1/false/缺失）。 */
export function validateEnableBody(body: unknown): void {
  if (!isPlainObject(body)) {
    throwPluginValidation([{ path: 'body', message: '请求体必须是对象' }]);
  }
  const errors: PluginFieldError[] = [];
  unknownKeys(body, ['acknowledgeRisk'], errors);
  if (body.acknowledgeRisk !== true) {
    errors.push({ path: 'body.acknowledgeRisk', message: '请先勾选风险确认' });
  }
  if (errors.length > 0) throwPluginValidation(errors);
}

/** 停用：空对象/无请求体；非空或其他字段拒绝。 */
export function validateEmptyBody(body: unknown): void {
  if (body === undefined || body === null) return;
  if (!isPlainObject(body)) {
    throwPluginValidation([{ path: 'body', message: '请求体必须是对象' }]);
  }
  const errors: PluginFieldError[] = [];
  unknownKeys(body, [], errors);
  if (errors.length > 0) throwPluginValidation(errors);
}

function validateAggregateIdsValue(value: unknown, errors: PluginFieldError[]): number[] | null {
  if (value === undefined) {
    errors.push({ path: 'body.aggregateIds', message: '缺少必填字段' });
    return null;
  }
  if (!Array.isArray(value)) {
    errors.push({ path: 'body.aggregateIds', message: '绑定列表必须是数组' });
    return null;
  }
  if (value.length > PLUGIN_MAX_BINDINGS) {
    errors.push({
      path: 'body.aggregateIds',
      message: `绑定数量超过 ${PLUGIN_MAX_BINDINGS} 上限`,
    });
    return null;
  }
  const seen = new Set<number>();
  for (const item of value) {
    if (!Number.isInteger(item) || (item as number) <= 0) {
      errors.push({ path: 'body.aggregateIds', message: '绑定列表包含无效聚合 ID' });
      return null;
    }
    if (seen.has(item as number)) {
      errors.push({ path: 'body.aggregateIds', message: '绑定列表包含重复聚合' });
      return null;
    }
    seen.add(item as number);
  }
  return [...seen].sort((left, right) => left - right);
}

/** 绑定整体替换：{aggregateIds: number[]}，返回升序去重后的 id 列表。 */
export function validateBindingsBody(body: unknown): number[] {
  if (!isPlainObject(body)) {
    throwPluginValidation([{ path: 'body', message: '请求体必须是对象' }]);
  }
  const errors: PluginFieldError[] = [];
  unknownKeys(body, ['aggregateIds'], errors);
  const ids = validateAggregateIdsValue(body.aggregateIds, errors);
  if (errors.length > 0 || !ids) throwPluginValidation(errors);
  return ids;
}
