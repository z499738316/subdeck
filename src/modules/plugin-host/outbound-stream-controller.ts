/* host.http.stream 控制器：并发槽、会话注册、独立限流结果审计（http_stream 60 秒节流）。 */
import { pluginError, messageOfCategory } from './errors.js';
import { resolveOutboundDeps } from './outbound-client.js';
import type { FetchPinnedFn, HopDeps, LookupFn } from './outbound-client.js';
import { parseHttpStreamInput } from './outbound-stream-request.js';
import { createOutboundStreamSession } from './outbound-stream-session.js';
import type { OutboundStreamSession } from './outbound-stream-session.js';
import type { OutboundSessionInit, OutboundStreamResult } from './outbound-stream-request.js';
import { resolveHttpStreamTimings, type HttpStreamTimings } from './plugin-http-limits.js';
import { STREAM_ID_PATTERN } from './stream-frames.js';
import type { StreamChannel } from './stream-frames.js';
import type { AuditMeta } from './audit.js';
import type { PluginPermissions } from './types.js';
import type { createPluginHostAuditLogger } from './audit.js';

type AuditLogger = ReturnType<typeof createPluginHostAuditLogger>;

export interface HttpStreamPluginIdentity {
  id: string;
  version: string;
  permissions: PluginPermissions;
}

export interface HttpStreamControllerDeps {
  clock: () => number;
  audit: AuditLogger;
  logger?: unknown;
  timings?: Partial<HttpStreamTimings> | null;
  lookup?: LookupFn;
  fetchPinned?: FetchPinnedFn;
  outboundDeps?: HopDeps;
  deny?: (plugin: HttpStreamPluginIdentity, reason: string) => void;
}

export interface HttpStreamDispatchMeta {
  channel?: StreamChannel;
  streamId?: string;
  deny: (reason: string) => void;
  signal?: AbortSignal;
}

export interface HttpStreamController {
  dispatch(
    plugin: HttpStreamPluginIdentity,
    rawParams: unknown,
    meta: HttpStreamDispatchMeta,
  ): Promise<{ status: number; headers: Record<string, string> }>;
  timings(): HttpStreamTimings;
  stats(): { active: number; plugins: number };
}

interface ControllerState {
  concurrencyPlugin: Map<string, number>;
  concurrencyGlobal: number;
  auditThrottle: Map<string, number>;
}

const MAX_THROTTLE = 2048;

function createState(): ControllerState {
  return { concurrencyPlugin: new Map(), concurrencyGlobal: 0, auditThrottle: new Map() };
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

function acquireSlots(
  state: ControllerState,
  timings: HttpStreamTimings,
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

function recordStreamResult(
  deps: HttpStreamControllerDeps,
  state: ControllerState,
  plugin: HttpStreamPluginIdentity,
  result: OutboundStreamResult,
): void {
  const now = deps.clock();
  if (
    throttled(state.auditThrottle, `${plugin.id}:${result.result}:${result.errorCategory}`, now)
  ) {
    return;
  }
  try {
    deps.audit.write('plugin_host.http_stream', plugin.id, {
      pluginId: plugin.id,
      version: plugin.version,
      method: 'http.stream',
      status: Math.max(0, Math.min(599, Math.trunc(result.status))),
      result: result.result,
      errorCategory: result.errorCategory,
      durationMs: Math.max(0, Math.min(2_147_483_647, Math.trunc(result.durationMs))),
      requestBytes: Math.max(0, Math.min(33_554_432, Math.trunc(result.requestBytes))),
      responseBytes: Math.max(0, Math.min(134_217_728, Math.trunc(result.responseBytes))),
      streamed: true,
    });
  } catch {
    /* 审计失败不影响流清理 */
  }
}

function validationError(meta: HttpStreamDispatchMeta, err: unknown): never {
  const code = String((err as { extra?: { code?: string } })?.extra?.code || 'invalid_params');
  const reason = code === 'network_denied' ? 'network_denied' : 'invalid_params';
  meta.deny(reason);
  if (err && typeof (err as { extra?: unknown }).extra === 'object') throw err;
  throw pluginError(reason === 'network_denied' ? 'network_denied' : 'invalid_params', {
    message: messageOfCategory(reason === 'network_denied' ? 'network_denied' : 'invalid_params'),
  });
}

function streamMetaOf(
  meta: HttpStreamDispatchMeta,
): { streamId: string; channel: StreamChannel } | null {
  const streamId = meta.streamId;
  const channel = meta.channel;
  if (!channel || typeof streamId !== 'string' || !STREAM_ID_PATTERN.test(streamId)) return null;
  return { streamId, channel };
}

function abortOnSignal(meta: HttpStreamDispatchMeta, session: OutboundStreamSession): () => void {
  const signal = meta.signal;
  if (!signal) return () => undefined;
  if (signal.aborted) {
    session.onAbort('timeout');
    return () => undefined;
  }
  const onAbort = (): void => session.onAbort('timeout');
  signal.addEventListener('abort', onAbort, { once: true });
  return () => signal.removeEventListener('abort', onAbort);
}

export function createHttpStreamController(deps: HttpStreamControllerDeps): HttpStreamController {
  const state = createState();
  const timings = resolveHttpStreamTimings(deps.timings);
  const outboundDeps =
    deps.outboundDeps ||
    resolveOutboundDeps({
      lookup: deps.lookup,
      fetchPinned: deps.fetchPinned,
    });
  return {
    timings: () => timings,
    stats: () => ({
      active: state.concurrencyGlobal,
      plugins: state.concurrencyPlugin.size,
    }),
    async dispatch(plugin, rawParams, meta) {
      const streamMeta = streamMetaOf(meta);
      if (!streamMeta) {
        meta.deny('invalid_params');
        throw pluginError('invalid_params', { message: messageOfCategory('invalid_params') });
      }
      let parsed;
      try {
        parsed = parseHttpStreamInput(rawParams);
      } catch (err) {
        return validationError(meta, err);
      }
      const release = acquireSlots(state, timings, plugin.id);
      if (!release) {
        meta.deny('rate_limited');
        throw pluginError('rate_limited', { message: messageOfCategory('rate_limited') });
      }
      const sessionId = streamMeta.streamId;
      const session = createSession(
        deps,
        state,
        plugin,
        parsed,
        streamMeta.channel,
        sessionId,
        release,
        meta,
        timings,
        outboundDeps,
      );
      if (!streamMeta.channel.register(sessionId, session)) {
        release();
        meta.deny('invalid_params');
        throw pluginError('invalid_params', { message: messageOfCategory('invalid_params') });
      }
      const startPromise = session.start();
      const removeAbort = abortOnSignal(meta, session);
      try {
        return await startPromise;
      } finally {
        removeAbort();
      }
    },
  };
}

function createSession(
  deps: HttpStreamControllerDeps,
  state: ControllerState,
  plugin: HttpStreamPluginIdentity,
  parsed: ReturnType<typeof parseHttpStreamInput>,
  channel: StreamChannel,
  sessionId: string,
  release: () => void,
  meta: HttpStreamDispatchMeta,
  timings: HttpStreamTimings,
  outboundDeps: HopDeps,
) {
  const init: OutboundSessionInit = {
    sessionId,
    plugin,
    parsed,
    channel,
    timings,
    deps: outboundDeps,
    clock: deps.clock,
    deny: (reason) => meta.deny(reason),
    onFinish: (result) => {
      release();
      recordStreamResult(deps, state, plugin, result);
    },
  };
  return createOutboundStreamSession(init);
}

export { resolveOutboundDeps };
export type { AuditMeta };
