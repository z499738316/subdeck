/*
 * 插件宿主代理订阅输入校验：复用页面共享的 normalizeSubscriptionInput /
 * validateSubscriptionState（URL/内容/合并状态），额外执行宿主更严格约束：
 * 未知字段拒绝（不回显键名）、严格类型、tag/process 边界、name 不可变与 ID/revision 格式。
 */
import { HttpError } from '../../../infra/errors.js';
import { SUBSCRIPTION_ID_PATTERN } from '../subscription-id.js';
import { normalizeSubscriptionInput, type SubscriptionPayload } from './input.js';

// eslint-disable-next-line no-control-regex -- 拒绝 C0/DEL 控制字符
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;
const REVISION_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const PROCESS_MAX_ITEMS = 200;
const PROCESS_MAX_BYTES = 1024 * 1024;
const TAG_MAX_ITEMS = 100;
const TAG_ITEM_MAX = 200;
const PROCESS_MAX_DEPTH = 12;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CREATE_FIELDS = new Set([
  'name',
  'displayName',
  'remark',
  'tag',
  'enabled',
  'source',
  'url',
  'content',
  'mergeSources',
  'ua',
  'subUserinfo',
  'noCache',
  'noFlow',
  'process',
]);
const UPDATE_FIELDS = new Set([
  'displayName',
  'remark',
  'tag',
  'enabled',
  'source',
  'url',
  'content',
  'mergeSources',
  'ua',
  'subUserinfo',
  'noCache',
  'noFlow',
  'process',
]);

export interface HostFieldError {
  path: string;
  message: string;
}

export interface HostCreateValidation {
  payload: SubscriptionPayload;
  enabled?: boolean;
}

export interface HostUpdateValidation {
  patch: SubscriptionPayload;
  enabled?: boolean;
}

export function hostError(
  code:
    'invalid_params' | 'already_exists' | 'engine_unavailable' | 'revision_conflict' | 'not_found',
  fieldErrors?: HostFieldError[],
): HttpError {
  const status = {
    invalid_params: 422,
    already_exists: 409,
    engine_unavailable: 503,
    revision_conflict: 409,
    not_found: 404,
  }[code];
  const message = {
    invalid_params: '参数不合法',
    already_exists: '订阅名称已存在',
    engine_unavailable: '订阅引擎不可用',
    revision_conflict: '数据已被修改，请重试',
    not_found: '对象不存在',
  }[code];
  return new HttpError(status, message, { code, fieldErrors });
}

export const ENGINE_CALL_MAX_TIMEOUT_MS = 20_000;

export interface EngineCallBudget {
  deadline?: number;
}

export function engineUnavailable(): HttpError {
  return hostError('engine_unavailable');
}

export function remainingEngineTimeout(deadline?: number): number | undefined {
  if (deadline === undefined) return undefined;
  const left = deadline - Date.now();
  if (left <= 0) throw engineUnavailable();
  return Math.min(ENGINE_CALL_MAX_TIMEOUT_MS, left);
}

export function assertEngineDeadline(deadline?: number): void {
  if (deadline !== undefined && Date.now() >= deadline) throw engineUnavailable();
}

export function isEngineTimeoutError(err: unknown): boolean {
  const rec = err as { status?: unknown; extra?: { code?: unknown }; name?: unknown } | null;
  return Boolean(
    rec && (rec.status === 504 || rec.extra?.code === 'timeout' || rec.name === 'AbortError'),
  );
}

function fieldFail(field: string, message: string): never {
  throw hostError('invalid_params', [{ path: `input.${field}`, message }]);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function mapSharedError(err: unknown): HttpError {
  const extra = (err as { extra?: { code?: unknown; fieldErrors?: unknown } } | null)?.extra;
  if (extra?.code === 'validation_failed' && Array.isArray(extra.fieldErrors)) {
    const fields: HostFieldError[] = [];
    for (const raw of extra.fieldErrors) {
      const record = raw as { path?: unknown; message?: unknown };
      const path = String(record?.path || 'input');
      const mapped = path.startsWith('body.')
        ? `input.${path.slice(5)}`
        : path === 'body'
          ? 'input'
          : path;
      fields.push({
        path: mapped.slice(0, 80),
        message: String(record?.message || '参数不合法').slice(0, 200),
      });
    }
    return hostError('invalid_params', fields);
  }
  if (
    err instanceof HttpError &&
    (err.status === 400 || err.status === 413 || err.status === 422)
  ) {
    return hostError('invalid_params');
  }
  return hostError('invalid_params');
}

export function hostErrorCode(err: unknown): string {
  return String((err as { extra?: { code?: unknown } } | null)?.extra?.code || '');
}

export function isHostNotFound(err: unknown): boolean {
  return (err as { status?: unknown } | null)?.status === 404 || hostErrorCode(err) === 'not_found';
}

export function mapHostEngineError(err: unknown, notFoundIsTarget: boolean): HttpError {
  if (isHostNotFound(err) && notFoundIsTarget) return hostError('not_found');
  const status = (err as { status?: unknown } | null)?.status;
  const code = hostErrorCode(err);
  if (status === 409 || code === 'conflict') return hostError('revision_conflict');
  if (
    status === 400 ||
    status === 413 ||
    status === 422 ||
    code === 'validation_failed' ||
    code === 'payload_too_large'
  ) {
    return hostError('invalid_params');
  }
  return hostError('engine_unavailable');
}

export function hostDeadline(
  options: { timeoutMs?: number; deadline?: number } | undefined,
  fallbackMs: number,
): number {
  if (typeof options?.deadline === 'number' && Number.isFinite(options.deadline)) {
    return options.deadline;
  }
  const timeout = Number(options?.timeoutMs);
  const ms = Number.isFinite(timeout) && timeout > 0 ? timeout : fallbackMs;
  return Date.now() + ms;
}

export function assertHostActive(deadline: number, signal?: AbortSignal): void {
  if (signal?.aborted) throw hostError('engine_unavailable');
  if (Date.now() >= deadline) throw hostError('engine_unavailable');
}

/** 计算下一步引擎调用剩余超时（受总预算与引擎单次上限约束）；超预算立即抛固定错误。 */
export function remainingHostTimeout(
  deadline: number,
  engineMaxMs: number,
  signal?: AbortSignal,
): number {
  assertHostActive(deadline, signal);
  return Math.min(engineMaxMs, deadline - Date.now());
}

export function validateHostId(value: unknown): string {
  if (typeof value !== 'string' || !SUBSCRIPTION_ID_PATTERN.test(value)) {
    throw hostError('invalid_params', [{ path: 'id', message: '订阅 ID 无效' }]);
  }
  return value;
}

export function validateExpectedRevision(value: unknown): string {
  if (typeof value !== 'string' || !REVISION_PATTERN.test(value)) {
    throw hostError('invalid_params', [
      { path: 'expectedRevision', message: 'expectedRevision 无效' },
    ]);
  }
  return value;
}

export function mapHostSharedError(err: unknown): HttpError {
  return mapSharedError(err);
}

function checkUnknownFields(input: Record<string, unknown>, allowed: Set<string>, update: boolean) {
  if (update && Object.hasOwn(input, 'name')) {
    throw hostError('invalid_params', [{ path: 'input.name', message: '订阅名称不可变' }]);
  }
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      throw hostError('invalid_params', [{ path: 'input', message: '包含不支持的字段' }]);
    }
  }
}

function checkStringFields(input: Record<string, unknown>) {
  for (const field of ['displayName', 'remark', 'url', 'content', 'ua', 'subUserinfo']) {
    if (input[field] !== undefined && typeof input[field] !== 'string') {
      fieldFail(field, '必须是字符串');
    }
  }
  for (const field of ['enabled', 'noCache', 'noFlow']) {
    if (input[field] !== undefined && typeof input[field] !== 'boolean') {
      fieldFail(field, '必须是布尔值');
    }
  }
  if (input.source !== undefined) {
    if (typeof input.source !== 'string') fieldFail('source', '未知的订阅来源类型');
    if (input.source !== 'local' && input.source !== 'remote') {
      fieldFail('source', '未知的订阅来源类型');
    }
  }
  if (input.mergeSources !== undefined) {
    if (typeof input.mergeSources !== 'string') fieldFail('mergeSources', '未知的合并来源方式');
    if (
      input.mergeSources !== '' &&
      input.mergeSources !== 'localFirst' &&
      input.mergeSources !== 'remoteFirst'
    ) {
      fieldFail('mergeSources', '未知的合并来源方式');
    }
  }
}

function checkTag(input: Record<string, unknown>) {
  if (input.tag === undefined) return;
  if (!Array.isArray(input.tag)) fieldFail('tag', '必须是数组');
  if (input.tag.length > TAG_MAX_ITEMS) fieldFail('tag', `最多 ${TAG_MAX_ITEMS} 项`);
  for (const item of input.tag) {
    if (typeof item !== 'string') fieldFail('tag', '每一项必须是字符串');
    const value = item.trim();
    if (!value) fieldFail('tag', '每一项不能为空');
    if (value.length > TAG_ITEM_MAX) fieldFail('tag', `每一项不能超过 ${TAG_ITEM_MAX} 个字符`);
    if (CONTROL_PATTERN.test(item)) fieldFail('tag', '不能包含控制字符');
  }
}

function isJsonValue(value: unknown, depth: number): boolean {
  if (depth > PROCESS_MAX_DEPTH) return false;
  if (value === null) return true;
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return true;
  if (type === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => isJsonValue(item, depth + 1));
  if (type !== 'object') return false;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_KEYS.has(key)) return false;
    if (!isJsonValue(record[key], depth + 1)) return false;
  }
  return true;
}

function checkProcess(input: Record<string, unknown>) {
  if (input.process === undefined) return;
  const process = input.process;
  if (!Array.isArray(process)) fieldFail('process', '处理流程必须是数组');
  if (process.length > PROCESS_MAX_ITEMS)
    fieldFail('process', `处理流程最多 ${PROCESS_MAX_ITEMS} 项`);
  if (!isJsonValue(process, 0)) fieldFail('process', '处理流程必须是可 JSON 序列化的值');
  let serialized: string;
  try {
    serialized = JSON.stringify(process);
  } catch {
    fieldFail('process', '处理流程必须是可 JSON 序列化的值');
  }
  if (Buffer.byteLength(serialized, 'utf8') > PROCESS_MAX_BYTES) {
    fieldFail('process', '处理流程序列化后过大');
  }
}

function normalizeStrict(input: Record<string, unknown>, create: boolean): SubscriptionPayload {
  checkStringFields(input);
  checkTag(input);
  checkProcess(input);
  try {
    return normalizeSubscriptionInput(input, { create });
  } catch (err) {
    throw mapSharedError(err);
  }
}

export function validateHostCreateInput(rawInput: unknown): HostCreateValidation {
  if (!isPlainObject(rawInput)) {
    throw hostError('invalid_params', [{ path: 'input', message: '参数必须是对象' }]);
  }
  checkUnknownFields(rawInput, CREATE_FIELDS, false);
  const payload = normalizeStrict(rawInput, true);
  const enabled = typeof rawInput.enabled === 'boolean' ? rawInput.enabled : undefined;
  return { payload, enabled };
}

export function validateHostUpdateInput(rawInput: unknown): HostUpdateValidation {
  if (!isPlainObject(rawInput)) {
    throw hostError('invalid_params', [{ path: 'input', message: '参数必须是对象' }]);
  }
  checkUnknownFields(rawInput, UPDATE_FIELDS, true);
  const keys = Object.keys(rawInput);
  if (keys.length === 0) {
    throw hostError('invalid_params', [{ path: 'input', message: '至少提供一个可更新字段' }]);
  }
  const patch = normalizeStrict(rawInput, false);
  delete patch.name;
  const enabled = typeof rawInput.enabled === 'boolean' ? rawInput.enabled : undefined;
  return { patch, enabled };
}
