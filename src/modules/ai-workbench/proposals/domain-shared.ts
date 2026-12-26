/*
 * 提案域端口共享 helper（Phase 1 批次 3）：字段黑名单、错误整理、目标缺失结果。
 */
import { HttpError } from '../../../infra/errors.js';
import type { DryRunResult } from './executors.js';

/** 来源地址类字段任何命名都不进提案（T12-04）。 */
export const FORBIDDEN_BODY_KEYS = new Set([
  'sourceurl',
  'source',
  'remote',
  'link',
  'slug',
  'origin',
  'accesstoken',
  'token',
  'content',
  'ua',
  'useragent',
  'userinfo',
  'confirmname',
  'confirmtitle',
  'confirmtargetchange',
]);

export function forbidUnknownKeys(args: Record<string, unknown>): void {
  for (const key of Object.keys(args)) {
    if (FORBIDDEN_BODY_KEYS.has(key.toLowerCase())) {
      throw new HttpError(422, `字段 ${key} 不可由提案指定`, { code: 'validation_failed' });
    }
  }
}

export function validationErrorsOf(errors: readonly string[]): string[] {
  return errors.map((message) => String(message).slice(0, 200));
}

export function notFoundTarget(): DryRunResult {
  return { ok: false, errors: ['目标对象不存在'] };
}
