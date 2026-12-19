/* L2 宿主 API 共享辅助：限流桶初始化、拒绝审计节流、写操作审计包装。 */
import { pluginError } from './errors.js';
import { SUBSCRIPTIONS_READ_TIMEOUT_MS, SUBSCRIPTIONS_WRITE_TIMEOUT_MS } from './types.js';
import type { HostSubscriptionCallOptions } from './types.js';
import type { HostApiContext, HostApiPluginIdentity } from './host-api.js';

export function ensureMaps(ctx: HostApiContext): void {
  if (!ctx.rateBuckets) ctx.rateBuckets = new Map();
  if (!ctx.auditThrottle) ctx.auditThrottle = new Map();
  if (!ctx.httpInflight) ctx.httpInflight = new Map();
}

const AUDIT_THROTTLE_WINDOW_MS = 60_000;
const MAX_AUDIT_THROTTLE_ENTRIES = 2000;

function pruneAuditThrottle(throttle: Map<string, number>, now: number): void {
  for (const [existingKey, last] of throttle) {
    if (now - last >= AUDIT_THROTTLE_WINDOW_MS) throttle.delete(existingKey);
  }
  while (throttle.size >= MAX_AUDIT_THROTTLE_ENTRIES) {
    const oldest = throttle.keys().next().value;
    if (oldest === undefined) break;
    throttle.delete(oldest);
  }
}

function writeAuditDenied(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  method: string,
  reason: string,
  key: string,
): void {
  ensureMaps(ctx);
  const throttle = ctx.auditThrottle as Map<string, number>;
  const last = throttle.get(key);
  const now = ctx.clock();
  if (last !== undefined && now - last < AUDIT_THROTTLE_WINDOW_MS) return;
  if (throttle.size >= MAX_AUDIT_THROTTLE_ENTRIES) pruneAuditThrottle(throttle, now);
  throttle.set(key, now);
  ctx.audit.write('plugin_host.api_denied', plugin.id, {
    pluginId: plugin.id,
    version: plugin.version,
    method,
    reason,
    result: 'denied',
  });
}

export function auditDenied(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  method: string,
  reason: string,
): void {
  writeAuditDenied(ctx, plugin, method, reason, `${plugin.id}:${method}`);
}

/** 公共路由/流式出站拒绝：按插件+方法+原因 60 秒节流。 */
export function auditDeniedByReason(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  method: string,
  reason: string,
): void {
  writeAuditDenied(ctx, plugin, method, reason, `${plugin.id}:${method}:${reason}`);
}

export function recordApiWrite(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  detail: Record<string, unknown>,
): void {
  try {
    ctx.audit.write('plugin_host.api_write', plugin.id, {
      pluginId: plugin.id,
      version: plugin.version,
      ...detail,
    });
  } catch {
    /* 审计写入失败不影响业务响应 */
  }
}

function auditWrite(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  capability: string,
  targetType: string,
  targetId: string | number | null,
  revision: number | null,
  result: 'ok' | 'failed',
  errorCategory?: string,
): void {
  recordApiWrite(ctx, plugin, {
    capability,
    targetType,
    targetId: targetId ?? undefined,
    revision: revision ?? undefined,
    result,
    ...(errorCategory ? { errorCategory } : {}),
  });
}

export function errorCategoryOf(err: unknown): string {
  return String((err as { extra?: { code?: unknown } })?.extra?.code || 'internal');
}

export interface SubscriptionCallTiming {
  timeoutMs: number;
  options: HostSubscriptionCallOptions;
}

export function buildSubscriptionCall(
  ctx: { subscriptionReadTimeoutMs?: number; subscriptionWriteTimeoutMs?: number },
  read: boolean,
  signal?: AbortSignal,
): SubscriptionCallTiming {
  const raw = read ? ctx.subscriptionReadTimeoutMs : ctx.subscriptionWriteTimeoutMs;
  const fallback = read ? SUBSCRIPTIONS_READ_TIMEOUT_MS : SUBSCRIPTIONS_WRITE_TIMEOUT_MS;
  const timeoutMs = Number.isFinite(raw) && Number(raw) > 0 ? Number(raw) : fallback;
  return {
    timeoutMs,
    options: { timeoutMs, deadline: Date.now() + timeoutMs, ...(signal ? { signal } : {}) },
  };
}

/** 宿主调用总预算保险：超时或 IPC 中止立即失败；失败优先，迟到结果不再写成功审计。 */
export async function withHostDeadline<T>(
  run: () => Promise<T>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (signal?.aborted) throw pluginError('engine_unavailable');
  let timer: NodeJS.Timeout | undefined;
  let removeAbort: (() => void) | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(pluginError('engine_unavailable')), timeoutMs);
    timer.unref?.();
    if (signal) {
      const onAbort = (): void => reject(pluginError('engine_unavailable'));
      signal.addEventListener('abort', onAbort, { once: true });
      removeAbort = () => signal.removeEventListener('abort', onAbort);
    }
  });
  try {
    return await Promise.race([run(), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
    removeAbort?.();
  }
}

export async function runWrite<T>(
  ctx: HostApiContext,
  plugin: HostApiPluginIdentity,
  capability: string,
  targetType: string,
  targetId: string | number | null,
  revision: number | null,
  action: () => Promise<T> | T,
): Promise<T> {
  try {
    const value = await action();
    auditWrite(ctx, plugin, capability, targetType, targetId, revision, 'ok');
    return value;
  } catch (err) {
    auditWrite(
      ctx,
      plugin,
      capability,
      targetType,
      targetId,
      revision,
      'failed',
      errorCategoryOf(err),
    );
    throw err;
  }
}
