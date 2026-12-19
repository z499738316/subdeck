/* L2 宿主 API 分发：显式白名单、权限二次校验、限流、CAS、受控投影与审计。 */
import { pluginError, messageOfCategory } from './errors.js';
import { methodAllowedByManifest, HOST_METHOD_PERMISSIONS } from './permissions.js';
import type { StoredConfig } from './config.js';
import type { LogManager } from './logging.js';
import type { PluginPermissions } from './types.js';
import type { PluginHttpClient } from './outbound-client.js';
import type { AuditMeta, createPluginHostAuditLogger } from './audit.js';
import type { listAggregates } from './host-data.js';
import { ensureMaps, auditDenied, auditDeniedByReason } from './host-api-helpers.js';
import type { HttpStreamController } from './outbound-stream-controller.js';
import type { StreamChannel } from './stream-frames.js';
import { dispatchKnown } from './host-api-methods.js';
import {
  executeSubscriptionMethod,
  isLargeSubscriptionCall,
  largeConcurrencyLimit,
  subscriptionMethodAllowed,
  type HostSubscriptionsPort,
} from './host-subscriptions.js';

type AuditLogger = ReturnType<typeof createPluginHostAuditLogger>;
type Dict = Record<string, unknown>;

export interface NotificationEmitter {
  emit(input: {
    pluginId: string;
    version: string;
    title: string;
    message: string;
    level: 'info' | 'warn' | 'error';
  }): Promise<{ matched?: number; queued?: number }>;
}

export interface HostApiContext {
  db: Parameters<typeof listAggregates>[0];
  dataDir: string;
  clock: () => number;
  audit: AuditLogger;
  logManager: LogManager;
  getStoredConfig: (pluginId: string) => StoredConfig;
  httpClient: PluginHttpClient;
  notify?: NotificationEmitter | null;
  subscriptions?: HostSubscriptionsPort | null;
  subscriptionReadTimeoutMs?: number;
  subscriptionWriteTimeoutMs?: number;
  subscriptionLargeInflight?: number;
  rateBuckets?: Map<string, { start: number; count: number }>;
  auditThrottle?: Map<string, number>;
  httpInflight?: Map<string, number>;
  httpStream?: HttpStreamController | null;
  httpStreamRate?: number;
}

export interface HostApiPluginIdentity {
  id: string;
  version: string;
  permissions: PluginPermissions;
}

const READ_METHODS = new Set([
  'config.get',
  'storage.kv.get',
  'storage.kv.list',
  'subscriptions.list',
  'subscriptions.get',
  'aggregates.list',
  'aggregates.get',
  'resources.list',
  'resources.get',
]);
const WRITE_METHODS = new Set([
  'storage.kv.set',
  'storage.kv.delete',
  'subscriptions.create',
  'subscriptions.update',
  'subscriptions.delete',
  'subscriptions.triggerSync',
  'aggregates.update',
]);
const METHOD_CAPS: Readonly<Record<string, string>> = Object.freeze({
  'subscriptions.create': 'subscriptions.write',
  'subscriptions.update': 'subscriptions.write',
  'subscriptions.delete': 'subscriptions.write',
  'subscriptions.triggerSync': 'subscriptions.write',
  'aggregates.update': 'aggregates.write',
  'storage.kv.set': 'storage.kv',
  'storage.kv.delete': 'storage.kv',
  'notifications.emit': 'notifications.emit',
});
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const METHOD_NAME_PATTERN = /^[a-z][A-Za-z0-9.]{0,63}$/;
const UNKNOWN_METHOD_LABEL = 'unknown';
const MAX_RATE_BUCKETS = 4096;

function isPlainObject(value: unknown): value is Dict {
  return Boolean(value) && typeof value === 'object' && Array.isArray(value) === false;
}

function hasForbiddenKey(value: unknown, depth = 0): boolean {
  // 与订阅 host-input 的 process 深度 ≤12 对齐（含 params/input/process 包装层留出余量）。
  if (depth > 16) return true;
  if (Array.isArray(value)) return value.some((item) => hasForbiddenKey(item, depth + 1));
  if (!isPlainObject(value)) return false;
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
    if (hasForbiddenKey(value[key], depth + 1)) return true;
  }
  return false;
}

function paramsObject(params: unknown): Dict {
  if (params === undefined || params === null) return {};
  if (!isPlainObject(params)) throw pluginError('invalid_params', { message: '参数必须是对象' });
  if (hasForbiddenKey(params)) throw pluginError('invalid_params', { message: '参数包含非法字段' });
  return params;
}

function isRateLimited(
  ctx: HostApiContext,
  pluginId: string,
  bucket: string,
  max: number,
): boolean {
  ensureMaps(ctx);
  const now = ctx.clock();
  const buckets = ctx.rateBuckets as Map<string, { start: number; count: number }>;
  if (buckets.size >= MAX_RATE_BUCKETS) {
    for (const [existingKey, existing] of buckets) {
      if (now - existing.start >= 60_000) buckets.delete(existingKey);
    }
    while (buckets.size >= MAX_RATE_BUCKETS) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
  }
  const key = `${pluginId}:${bucket}`;
  let current = buckets.get(key);
  if (!current || now - current.start >= 60_000) current = { start: now, count: 0 };
  if (current.count >= max) {
    buckets.set(key, current);
    return true;
  }
  current.count += 1;
  buckets.set(key, current);
  return false;
}

function rejectUnknownMethod(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  reason: 'unknown_method' | 'invalid_method',
): never {
  if (isRateLimited(ctx, plugin.id, '__unknown__', 60)) {
    auditDenied(ctx, plugin, UNKNOWN_METHOD_LABEL, 'rate_limited');
    throw pluginError('rate_limited', { message: messageOfCategory('rate_limited') });
  }
  auditDenied(ctx, plugin, UNKNOWN_METHOD_LABEL, reason);
  throw pluginError('permission_denied', { message: messageOfCategory('permission_denied') });
}

function enforceUnknownShape(ctx: HostApiContext, plugin: HostApiPluginIdentity): never {
  return rejectUnknownMethod(ctx, plugin, 'invalid_method');
}

function enforceMethodPolicy(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  method: string,
  rawParams: unknown,
): void {
  if (!METHOD_NAME_PATTERN.test(method)) rejectUnknownMethod(ctx, plugin, 'invalid_method');
  if (!Object.hasOwn(HOST_METHOD_PERMISSIONS, method)) {
    rejectUnknownMethod(ctx, plugin, 'unknown_method');
  }
  const allowed =
    method === 'subscriptions.create' || method === 'subscriptions.update'
      ? subscriptionMethodAllowed(plugin.permissions, method, rawParams)
      : methodAllowedByManifest(plugin.permissions, method);
  if (!allowed) {
    if (method === 'http.stream') auditDeniedByReason(ctx, plugin, method, 'permission_denied');
    else auditDenied(ctx, plugin, method, 'permission_denied');
    throw pluginError('permission_denied', { message: messageOfCategory('permission_denied') });
  }
}

function limitBucketOf(method: string): string {
  if (method === 'subscriptions.list' || method === 'subscriptions.get') {
    return 'subscriptions.read';
  }
  if (
    method === 'subscriptions.create' ||
    method === 'subscriptions.update' ||
    method === 'subscriptions.delete' ||
    method === 'subscriptions.triggerSync'
  ) {
    return 'subscriptions.write';
  }
  return method;
}

function checkLimits(ctx: HostApiContext, plugin: HostApiPluginIdentity, method: string): void {
  let max = READ_METHODS.has(method) ? 600 : 60;
  if (method === 'notifications.emit') max = 30;
  if (method === 'http.request') max = 120;
  if (method === 'http.stream') max = ctx.httpStreamRate ?? 120;
  if (method === 'log.write') max = 600;
  if (isRateLimited(ctx, plugin.id, limitBucketOf(method), max)) {
    if (method === 'http.stream') auditDeniedByReason(ctx, plugin, method, 'rate_limited');
    else auditDenied(ctx, plugin, method, 'rate_limited');
    throw pluginError('rate_limited', { message: messageOfCategory('rate_limited') });
  }
}

function acquireLargeSlot(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  method: string,
): void {
  const current = ctx.subscriptionLargeInflight ?? 0;
  if (current >= largeConcurrencyLimit()) {
    auditDenied(ctx, plugin, method, 'rate_limited');
    throw pluginError('rate_limited', { message: messageOfCategory('rate_limited') });
  }
  ctx.subscriptionLargeInflight = current + 1;
}

export interface HostCallOptions {
  signal?: AbortSignal;
  stream?: { channel?: StreamChannel; streamId?: string };
}

function dispatchHttpStream(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  rawParams: unknown,
  options: HostCallOptions,
): Promise<unknown> {
  if (!ctx.httpStream) {
    auditDeniedByReason(ctx, plugin, 'http.stream', 'invalid_params');
    throw pluginError('invalid_params', { message: messageOfCategory('invalid_params') });
  }
  return ctx.httpStream.dispatch(plugin, rawParams, {
    channel: options.stream?.channel,
    streamId: options.stream?.streamId,
    deny: (reason) => auditDeniedByReason(ctx, plugin, 'http.stream', reason),
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

export async function dispatchHostApi(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  method: string,
  rawParams: unknown,
  auditMeta?: AuditMeta,
  options: HostCallOptions = {},
): Promise<unknown> {
  void auditMeta;
  if (typeof method !== 'string') {
    enforceUnknownShape(ctx, plugin);
  }
  enforceMethodPolicy(ctx, plugin, method as string, rawParams);
  checkLimits(ctx, plugin, method as string);
  if (method === 'http.stream') {
    return dispatchHttpStream(ctx, plugin, rawParams, options);
  }
  const params = paramsObject(rawParams);
  const large = isLargeSubscriptionCall(method as string, params);
  if (large) acquireLargeSlot(ctx, plugin, method as string);
  try {
    return await dispatchSubscriptionOrKnown(ctx, plugin, method as string, params, options);
  } finally {
    if (large)
      ctx.subscriptionLargeInflight = Math.max(0, (ctx.subscriptionLargeInflight || 1) - 1);
  }
}

async function dispatchSubscriptionOrKnown(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  method: string,
  params: Dict,
  options: HostCallOptions,
): Promise<unknown> {
  if (method.startsWith('subscriptions.')) {
    return executeSubscriptionMethod(ctx, plugin, method, params, options);
  }
  return dispatchKnown(ctx, plugin, method, params);
}

export function isHostReadMethod(method: string): boolean {
  return READ_METHODS.has(method);
}

export function isHostWriteMethod(method: string): boolean {
  return WRITE_METHODS.has(method);
}

export function requiredPermissionFor(method: string): string | undefined {
  return HOST_METHOD_PERMISSIONS[method];
}

export { METHOD_CAPS };
