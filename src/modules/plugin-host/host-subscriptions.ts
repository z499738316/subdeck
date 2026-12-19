/*
 * L2 宿主代理订阅 API：字段级权限分类、严格参数形状、端口错误映射、
 * 正向白名单投影清洗与写操作审计（仅 method/capability/targetId/revision 等白名单）。
 */
import { pluginError } from './errors.js';
import { SUBSCRIPTIONS_LARGE_CONCURRENCY, SUBSCRIPTIONS_WRITE_TIMEOUT_MS } from './types.js';
import type {
  HostSubscriptionCallOptions,
  HostSubscriptionProjection,
  HostSubscriptionsPort,
} from './types.js';
import {
  buildSubscriptionCall,
  errorCategoryOf,
  recordApiWrite,
  withHostDeadline,
} from './host-api-helpers.js';
import type { HostApiContext, HostApiPluginIdentity } from './host-api.js';
import type { PluginPermissions } from './types.js';

type Dict = Record<string, unknown>;

export type {
  HostSubscriptionCallOptions,
  HostSubscriptionProjection,
  HostSubscriptionsPort,
} from './types.js';

const CONTENT_FIELDS = new Set([
  'source',
  'url',
  'content',
  'mergeSources',
  'ua',
  'subUserinfo',
  'process',
  'noCache',
  'noFlow',
]);
const METADATA_FIELDS = new Set(['displayName', 'remark', 'tag', 'enabled']);
const SUB_ID_PATTERN = /^sub_[A-Za-z0-9_-]{43}$/;
const REVISION_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const SAFE_ERROR_CODES = new Set([
  'invalid_params',
  'already_exists',
  'engine_unavailable',
  'revision_conflict',
  'not_found',
]);
const ALLOWED_PARAMS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'subscriptions.list': [],
  'subscriptions.get': ['id'],
  'subscriptions.create': ['input'],
  'subscriptions.update': ['id', 'input', 'expectedRevision'],
  'subscriptions.delete': ['id', 'expectedRevision'],
  'subscriptions.triggerSync': ['id'],
});
const FIELD_PATH_PATTERN = /^(?:input(?:\.[A-Za-z][A-Za-z0-9]*)?|id|expectedRevision)$/;
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/; // eslint-disable-line no-control-regex -- 拒绝控制字符

function isPlainObject(value: unknown): value is Dict {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function inputOf(rawParams: unknown): Dict | null {
  if (!isPlainObject(rawParams)) return null;
  return isPlainObject(rawParams.input) ? rawParams.input : null;
}

function inputCategories(rawParams: unknown): { hasContent: boolean; hasMetadata: boolean } {
  const input = inputOf(rawParams);
  if (!input) return { hasContent: false, hasMetadata: false };
  const keys = Object.keys(input);
  return {
    hasContent: keys.some((key) => CONTENT_FIELDS.has(key)),
    hasMetadata: keys.some((key) => METADATA_FIELDS.has(key)),
  };
}

function has(permissions: PluginPermissions, token: string): boolean {
  return permissions.hostApi.includes(token as never);
}

/** 方法级+字段级权限矩阵：create 需 write（内容字段另需 content.write）；update 按字段类别。 */
export function subscriptionMethodAllowed(
  permissions: PluginPermissions,
  method: string,
  rawParams: unknown,
): boolean {
  const { hasContent, hasMetadata } = inputCategories(rawParams);
  if (method === 'subscriptions.create') {
    if (!has(permissions, 'subscriptions.write')) return false;
    return !hasContent || has(permissions, 'subscriptions.content.write');
  }
  if (method === 'subscriptions.update') {
    if (hasContent && hasMetadata) {
      return (
        has(permissions, 'subscriptions.write') && has(permissions, 'subscriptions.content.write')
      );
    }
    if (hasContent) return has(permissions, 'subscriptions.content.write');
    return has(permissions, 'subscriptions.write');
  }
  return true;
}

export function subscriptionWriteCapability(method: string, rawParams: unknown): string {
  if (method === 'subscriptions.create' || method === 'subscriptions.update') {
    return inputCategories(rawParams).hasContent
      ? 'subscriptions.content.write'
      : 'subscriptions.write';
  }
  return 'subscriptions.write';
}

export function isLargeSubscriptionCall(method: string, params: Dict): boolean {
  if (method !== 'subscriptions.create' && method !== 'subscriptions.update') return false;
  const input = isPlainObject(params.input) ? params.input : null;
  if (!input) return false;
  if (typeof input.content === 'string' && Buffer.byteLength(input.content, 'utf8') > 1024 * 1024) {
    return true;
  }
  if (Array.isArray(input.process)) {
    try {
      return Buffer.byteLength(JSON.stringify(input.process), 'utf8') > 1024 * 1024;
    } catch {
      return true;
    }
  }
  return false;
}

export function largeConcurrencyLimit(): number {
  return SUBSCRIPTIONS_LARGE_CONCURRENCY;
}

export function validateSubscriptionParamShape(method: string, params: Dict): void {
  const allowed = ALLOWED_PARAMS[method];
  if (!allowed) throw pluginError('invalid_params', { message: '参数不合法' });
  for (const key of Object.keys(params)) {
    if (!allowed.includes(key)) {
      throw pluginError('invalid_params', {
        fieldErrors: [{ path: 'params', message: '包含不支持的字段' }],
      });
    }
  }
}

function safeFieldErrors(err: unknown): Array<{ path: string; message: string }> | undefined {
  const raw = (err as { extra?: { fieldErrors?: unknown } } | null)?.extra?.fieldErrors;
  if (!Array.isArray(raw)) return undefined;
  const fields: Array<{ path: string; message: string }> = [];
  for (const item of raw) {
    const record = item as { path?: unknown; message?: unknown };
    const path = String(record?.path || '');
    const message = String(record?.message || '').slice(0, 200);
    if (!FIELD_PATH_PATTERN.test(path) || !message || CONTROL_PATTERN.test(message)) continue;
    fields.push({ path, message });
  }
  return fields.length ? fields : undefined;
}

export function mapSubscriptionPortError(err: unknown): ReturnType<typeof pluginError> {
  const rawCode = errorCategoryOf(err);
  if (!SAFE_ERROR_CODES.has(rawCode)) {
    return pluginError('internal', { message: '服务暂时不可用' });
  }
  if (rawCode === 'invalid_params') {
    const fieldErrors = safeFieldErrors(err);
    return pluginError('invalid_params', fieldErrors ? { fieldErrors } : {});
  }
  return pluginError(
    rawCode as 'already_exists' | 'engine_unavailable' | 'revision_conflict' | 'not_found',
  );
}

export function sanitizeSubscriptionProjection(value: unknown): HostSubscriptionProjection {
  const raw = isPlainObject(value) ? value : {};
  const source = raw.source === 'local' ? 'local' : 'remote';
  const mergeSources =
    raw.mergeSources === 'localFirst' || raw.mergeSources === 'remoteFirst' ? raw.mergeSources : '';
  return {
    id: String(raw.id ?? ''),
    name: String(raw.name ?? ''),
    displayName: String(raw.displayName ?? ''),
    remark: String(raw.remark ?? ''),
    tag: Array.isArray(raw.tag) ? raw.tag.map((item) => String(item ?? '')) : [],
    enabled: raw.enabled === true,
    source,
    mergeSources,
    host: String(raw.host ?? ''),
    urlCount: Number.isInteger(raw.urlCount) ? Number(raw.urlCount) : 0,
    processCount: Number.isInteger(raw.processCount) ? Number(raw.processCount) : 0,
    noCache: raw.noCache === true,
    noFlow: raw.noFlow === true,
    revision: String(raw.revision ?? ''),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  };
}

function safeTargetId(value: unknown): string | undefined {
  return typeof value === 'string' && SUB_ID_PATTERN.test(value) ? value : undefined;
}

function safeExpectedRevision(value: unknown): string | undefined {
  return typeof value === 'string' && REVISION_PATTERN.test(value) ? value : undefined;
}

function requirePort(ctx: HostApiContext): HostSubscriptionsPort {
  if (!ctx.subscriptions) throw pluginError('engine_unavailable');
  return ctx.subscriptions;
}

function auditSuccess(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  method: string,
  capability: string,
  targetId: string | undefined,
  revision: string | undefined,
): void {
  recordApiWrite(ctx, plugin, {
    method,
    capability,
    targetType: 'subscription',
    ...(targetId ? { targetId } : {}),
    ...(revision ? { revision } : {}),
    result: 'ok',
  });
}

function auditFailure(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  method: string,
  capability: string,
  targetId: string | undefined,
  revision: string | undefined,
  category: string,
): void {
  recordApiWrite(ctx, plugin, {
    method,
    capability,
    targetType: 'subscription',
    ...(targetId ? { targetId } : {}),
    ...(revision && category === 'revision_conflict' ? { revision } : {}),
    result: 'failed',
    errorCategory: category,
  });
}

function cleanSubscriptionResult(method: string, result: unknown): unknown {
  if (method === 'subscriptions.delete') {
    const record = isPlainObject(result) ? result : {};
    const warnings = Array.isArray(record.warnings)
      ? record.warnings.filter((item) => item === 'engine_sync_pending')
      : [];
    return {
      deleted: true,
      id: String(record.id ?? ''),
      ...(warnings.length ? { warnings } : {}),
    };
  }
  if (method === 'subscriptions.triggerSync') {
    const record = isPlainObject(result) ? result : {};
    return { ok: true, id: String(record.id ?? ''), synced: true };
  }
  return sanitizeSubscriptionProjection(result);
}

function invokePortWrite(
  port: HostSubscriptionsPort,
  method: string,
  params: Dict,
  options: HostSubscriptionCallOptions,
): Promise<unknown> {
  if (method === 'subscriptions.create') return port.create(params.input, options);
  if (method === 'subscriptions.update') {
    return port.update(params.id, params.input, params.expectedRevision, options);
  }
  if (method === 'subscriptions.delete') {
    return port.remove(params.id, params.expectedRevision, options);
  }
  return port.triggerSync(params.id, options);
}

function auditAndCleanWriteResult(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  method: string,
  capability: string,
  params: Dict,
  result: unknown,
): unknown {
  const cleaned = cleanSubscriptionResult(method, result);
  const projection = isPlainObject(cleaned) ? cleaned : {};
  const revision =
    method === 'subscriptions.delete' || method === 'subscriptions.triggerSync'
      ? undefined
      : typeof projection.revision === 'string' && REVISION_PATTERN.test(projection.revision)
        ? projection.revision
        : undefined;
  auditSuccess(
    ctx,
    plugin,
    method,
    capability,
    safeTargetId(projection.id) || safeTargetId(params.id),
    revision,
  );
  return cleaned;
}

function writeSubscriptionMethod(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  method: string,
  params: Dict,
  callOptions: { signal?: AbortSignal } = {},
): Promise<unknown> {
  const capability = subscriptionWriteCapability(method, params);
  const failTarget = safeTargetId(params.id);
  const expectedRevision = safeExpectedRevision(params.expectedRevision);
  return (async () => {
    try {
      validateSubscriptionParamShape(method, params);
      const port = requirePort(ctx);
      const { timeoutMs, options } = buildSubscriptionCall(ctx, false, callOptions.signal);
      const result = await withHostDeadline(
        () => invokePortWrite(port, method, params, options),
        timeoutMs,
        callOptions.signal,
      );
      return auditAndCleanWriteResult(ctx, plugin, method, capability, params, result);
    } catch (err) {
      const mapped = mapSubscriptionPortError(err);
      auditFailure(
        ctx,
        plugin,
        method,
        capability,
        failTarget,
        expectedRevision,
        errorCategoryOf(mapped),
      );
      throw mapped;
    }
  })();
}

function readSubscriptionMethod(
  ctx: HostApiContext,
  method: string,
  params: Dict,
  callOptions: { signal?: AbortSignal } = {},
): Promise<unknown> {
  return (async () => {
    validateSubscriptionParamShape(method, params);
    const port = requirePort(ctx);
    const { timeoutMs, options } = buildSubscriptionCall(ctx, true, callOptions.signal);
    try {
      if (method === 'subscriptions.list') {
        const items = await withHostDeadline(
          () => port.list(options),
          timeoutMs,
          callOptions.signal,
        );
        return { items: items.map(sanitizeSubscriptionProjection) };
      }
      const value = await withHostDeadline(
        () => port.get(params.id, options),
        timeoutMs,
        callOptions.signal,
      );
      return sanitizeSubscriptionProjection(value);
    } catch (err) {
      throw mapSubscriptionPortError(err);
    }
  })();
}

export function executeSubscriptionMethod(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  method: string,
  params: Dict,
  callOptions: { signal?: AbortSignal } = {},
): Promise<unknown> {
  if (method === 'subscriptions.list' || method === 'subscriptions.get') {
    return readSubscriptionMethod(ctx, method, params, callOptions);
  }
  return writeSubscriptionMethod(ctx, plugin, method, params, callOptions);
}

export { SUBSCRIPTIONS_WRITE_TIMEOUT_MS };
