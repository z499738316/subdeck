/* 公共路由控制器状态：限流桶、并发槽、节流与拒绝/请求审计写入（无正文/敏感字段）。 */
import type { PublicHttpDenyReason, PublicHttpTimings } from './plugin-http-limits.js';
import { PUBLIC_HTTP_RATE_WINDOW_MS } from './plugin-http-limits.js';
import { sendPublicError } from './public-http-errors.js';
import type { PublicRawRequestLike } from './public-http-headers.js';
import type {
  PublicHttpRawRequest,
  PublicHttpRawResponse,
  PublicSessionResult,
} from './public-http-session-core.js';
import type { StreamChannel } from './stream-frames.js';
import type { RuntimeStatus } from './types.js';

export interface PublicPluginSnapshot {
  id: string;
  version: string;
  enabled: boolean;
  publicHttp: boolean;
  status: RuntimeStatus;
  httpCapable: boolean | null;
  channel: StreamChannel | null;
}

export interface PublicHttpAuditLike {
  write(action: string, pluginId: string, detail: Record<string, unknown>): void;
}

export interface Bucket {
  start: number;
  count: number;
}

export interface RateResult {
  allowed: boolean;
  retryAfter: number;
}

export interface PublicHttpControlState {
  globalIp: Map<string, Bucket>;
  pluginIp: Map<string, Bucket>;
  plugin: Map<string, Bucket>;
  concurrencyPlugin: Map<string, number>;
  concurrencyGlobal: number;
  denyThrottle: Map<string, number>;
  auditThrottle: Map<string, number>;
}

export interface PublicHttpControlDeps {
  clock: () => number;
  audit: PublicHttpAuditLike;
  timings: PublicHttpTimings;
}

export const MAX_BUCKETS = 4096;
const MAX_THROTTLE = 2048;

export function createControlState(): PublicHttpControlState {
  return {
    globalIp: new Map(),
    pluginIp: new Map(),
    plugin: new Map(),
    concurrencyPlugin: new Map(),
    concurrencyGlobal: 0,
    denyThrottle: new Map(),
    auditThrottle: new Map(),
  };
}

function retryAfterSeconds(start: number, now: number): number {
  const remaining = start + PUBLIC_HTTP_RATE_WINDOW_MS - now;
  return Math.min(60, Math.max(1, Math.ceil(remaining / 1000)));
}

function pruneBuckets(map: Map<string, Bucket>, now: number): void {
  if (map.size < MAX_BUCKETS) return;
  for (const [key, bucket] of map) {
    if (now - bucket.start >= PUBLIC_HTTP_RATE_WINDOW_MS) map.delete(key);
  }
  while (map.size >= MAX_BUCKETS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function checkRate(
  map: Map<string, Bucket>,
  key: string,
  max: number,
  now: number,
): RateResult {
  pruneBuckets(map, now);
  let bucket = map.get(key);
  if (!bucket || now - bucket.start >= PUBLIC_HTTP_RATE_WINDOW_MS) {
    bucket = { start: now, count: 0 };
  }
  if (bucket.count >= max) {
    map.set(key, bucket);
    return { allowed: false, retryAfter: retryAfterSeconds(bucket.start, now) };
  }
  bucket.count += 1;
  map.set(key, bucket);
  return { allowed: true, retryAfter: 0 };
}

function throttled(store: Map<string, number>, key: string, now: number): boolean {
  const last = store.get(key);
  if (last !== undefined && now - last < 60_000) return true;
  if (store.size >= MAX_THROTTLE) {
    for (const [item, at] of store) {
      if (now - at >= 60_000) store.delete(item);
    }
    while (store.size >= MAX_THROTTLE) {
      const oldest = store.keys().next().value;
      if (oldest === undefined) break;
      store.delete(oldest);
    }
  }
  store.set(key, now);
  return false;
}

export function headerString(raw: PublicRawRequestLike | null | undefined, name: string): string {
  const value = raw?.headers?.[name];
  if (Array.isArray(value)) return value.join(', ');
  return typeof value === 'string' ? value : '';
}

export function requestHasBody(raw: PublicRawRequestLike): boolean {
  const headers = raw.headers || {};
  if (headers['transfer-encoding'] !== undefined) return true;
  const rawLength = headerString(raw, 'content-length').split(',')[0].trim();
  if (!rawLength) return false;
  const length = Number(rawLength);
  return !Number.isFinite(length) || length > 0;
}

export function denyPublic(
  deps: PublicHttpControlDeps,
  state: PublicHttpControlState,
  snapshot: PublicPluginSnapshot,
  reason: PublicHttpDenyReason,
): void {
  const now = deps.clock();
  if (throttled(state.denyThrottle, `${snapshot.id}:plugin-http:${reason}`, now)) return;
  try {
    deps.audit.write('plugin_host.api_denied', snapshot.id, {
      pluginId: snapshot.id,
      version: snapshot.version,
      method: 'plugin-http',
      reason,
      result: 'denied',
    });
  } catch {
    /* 审计失败不影响响应 */
  }
}

export function recordPublicHttpRequest(
  deps: PublicHttpControlDeps,
  state: PublicHttpControlState,
  snapshot: PublicPluginSnapshot,
  method: string,
  result: PublicSessionResult,
): void {
  const now = deps.clock();
  const key = `${snapshot.id}:${method}:${result.result}:${result.errorCategory}`;
  if (throttled(state.auditThrottle, key, now)) return;
  try {
    deps.audit.write('plugin_host.http_request', snapshot.id, {
      pluginId: snapshot.id,
      version: snapshot.version,
      method,
      status: Math.max(0, Math.min(599, Math.trunc(result.status))),
      result: result.result,
      errorCategory: result.errorCategory,
      durationMs: Math.max(0, Math.min(2_147_483_647, Math.trunc(result.durationMs))),
      requestBytes: Math.max(0, Math.min(33_554_432, Math.trunc(result.requestBytes))),
      responseBytes: Math.max(0, Math.min(134_217_728, Math.trunc(result.responseBytes))),
      streamed: true,
    });
  } catch {
    /* 审计失败不影响响应 */
  }
}

export function acquireConcurrency(
  state: PublicHttpControlState,
  timings: PublicHttpTimings,
  pluginId: string,
): (() => void) | null {
  const current = state.concurrencyPlugin.get(pluginId) || 0;
  if (current >= timings.concurrencyPerPlugin) return null;
  if (state.concurrencyGlobal >= timings.concurrencyGlobal) return null;
  state.concurrencyPlugin.set(pluginId, current + 1);
  state.concurrencyGlobal += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = state.concurrencyPlugin.get(pluginId) || 1;
    if (count <= 1) state.concurrencyPlugin.delete(pluginId);
    else state.concurrencyPlugin.set(pluginId, count - 1);
    state.concurrencyGlobal = Math.max(0, state.concurrencyGlobal - 1);
  };
}

export function publicErrorResponse(
  deps: PublicHttpControlDeps,
  state: PublicHttpControlState,
  rawReq: PublicHttpRawRequest,
  rawRes: PublicHttpRawResponse,
  requestId: string,
  snapshot: PublicPluginSnapshot | null,
  status: number,
  code: string,
  reason: PublicHttpDenyReason,
  extraHeaders: Record<string, string> = {},
): void {
  if (snapshot) denyPublic(deps, state, snapshot, reason);
  sendPublicError(rawRes, rawReq, status, code, requestId, extraHeaders);
}

export function publicSessionStats(state: PublicHttpControlState): {
  active: number;
  plugins: number;
} {
  return { active: state.concurrencyGlobal, plugins: state.concurrencyPlugin.size };
}
