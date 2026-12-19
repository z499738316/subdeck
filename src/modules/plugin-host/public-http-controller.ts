/* 公共插件路由控制器：限流、并发、可用性矩阵、鉴权隔离、请求校验、会话分发与审计。 */
import { resolveClientIp } from '../../infra/client-ip.js';
import {
  isPublicHttpPath,
  newPublicRequestId,
  publicHttpFallbackDecision,
  sendPublicError,
  sendPublicOptions,
} from './public-http-errors.js';
import { extractPublicHttpIdHint, parsePublicHttpTarget } from './public-http-parse.js';
import type { PublicQuery } from './public-http-parse.js';
import { createPublicHttpSession } from './public-http-session.js';
import type { PublicHttpRawRequest, PublicHttpRawResponse } from './public-http-session-core.js';
import {
  PUBLIC_HTTP_ALLOW,
  PUBLIC_HTTP_METHODS,
  STREAM_MAX_FRAME_BYTES,
} from './plugin-http-limits.js';
import type { PublicHttpDenyReason, PublicHttpTimings } from './plugin-http-limits.js';
import { newStreamId, streamFrameBytes } from './stream-frames.js';
import type { StreamChannel } from './stream-frames.js';
import {
  acquireConcurrency,
  checkRate,
  createControlState,
  denyPublic,
  publicErrorResponse,
  recordPublicHttpRequest,
  type PublicHttpAuditLike,
  type PublicHttpControlDeps,
  type PublicHttpControlState,
  type PublicPluginSnapshot,
} from './public-http-control-state.js';
import { availabilityProblem, bodyChecks, headerChecks } from './public-http-validate.js';

export type { PublicHttpAuditLike, PublicPluginSnapshot } from './public-http-control-state.js';

export interface PublicHttpControllerDeps {
  clock: () => number;
  audit: PublicHttpAuditLike;
  timings: PublicHttpTimings;
  resolvePlugin: (id: string) => PublicPluginSnapshot | null;
  requestId?: () => string;
}

export interface PublicHttpController {
  handle(rawReq: PublicHttpRawRequest, rawRes: PublicHttpRawResponse): Promise<void>;
  handleFallback(
    rawReq: PublicHttpRawRequest,
    rawRes: PublicHttpRawResponse,
    frameworkError: boolean,
  ): void;
  stats(): { active: number; plugins: number };
}

interface DispatchTarget {
  method: string;
  path: string;
  query: PublicQuery;
  headers: Record<string, string>;
  hasBody: boolean;
}

interface RequestCtx {
  deps: PublicHttpControllerDeps;
  state: PublicHttpControlState;
  rawReq: PublicHttpRawRequest;
  rawRes: PublicHttpRawResponse;
  requestId: string;
  method: string;
  rawUrl: string;
  ip: string;
}

function makeCtx(
  deps: PublicHttpControllerDeps,
  state: PublicHttpControlState,
  rawReq: PublicHttpRawRequest,
  rawRes: PublicHttpRawResponse,
  requestId: string,
  method: string,
  rawUrl: string,
): RequestCtx {
  return {
    deps,
    state,
    rawReq,
    rawRes,
    requestId,
    method,
    rawUrl,
    ip: resolveClientIp(rawReq as never) || 'unknown',
  };
}

function fail(
  ctx: RequestCtx,
  snapshot: PublicPluginSnapshot | null,
  status: number,
  code: string,
  reason: PublicHttpDenyReason,
  extra: Record<string, string> = {},
): void {
  publicErrorResponse(
    ctx.deps,
    ctx.state,
    ctx.rawReq,
    ctx.rawRes,
    ctx.requestId,
    snapshot,
    status,
    code,
    reason,
    extra,
  );
}

function failDirect(
  ctx: RequestCtx,
  status: number,
  code: string,
  extra: Record<string, string> = {},
): void {
  sendPublicError(ctx.rawRes, ctx.rawReq, status, code, ctx.requestId, extra);
}

function recover(ctx: RequestCtx): void {
  try {
    if (!ctx.rawRes.headersSent) {
      sendPublicError(ctx.rawRes, ctx.rawReq, 500, 'plugin_error', ctx.requestId);
    } else {
      ctx.rawRes.destroy();
    }
  } catch {
    /* 连接已关闭 */
  }
}

function checkGlobalRate(ctx: RequestCtx): boolean {
  const result = checkRate(
    ctx.state.globalIp,
    ctx.ip,
    ctx.deps.timings.rateGlobalIp,
    ctx.deps.clock(),
  );
  if (result.allowed) return true;
  const hint = extractPublicHttpIdHint(ctx.rawUrl);
  const snapshot = hint ? ctx.deps.resolvePlugin(hint) : null;
  if (snapshot) denyPublic(ctx.deps, ctx.state, snapshot, 'rate_limited');
  failDirect(ctx, 429, 'rate_limited', { 'retry-after': String(result.retryAfter) });
  return false;
}

function checkPluginRates(ctx: RequestCtx, snapshot: PublicPluginSnapshot): boolean {
  const now = ctx.deps.clock();
  const timings = ctx.deps.timings;
  const perIp = checkRate(
    ctx.state.pluginIp,
    `${snapshot.id}:${ctx.ip}`,
    timings.ratePluginIp,
    now,
  );
  const perPlugin = perIp.allowed
    ? checkRate(ctx.state.plugin, snapshot.id, timings.ratePlugin, now)
    : perIp;
  if (perIp.allowed && perPlugin.allowed) return true;
  const retry = !perIp.allowed ? perIp.retryAfter : perPlugin.retryAfter;
  fail(ctx, snapshot, 429, 'rate_limited', 'rate_limited', { 'retry-after': String(retry) });
  return false;
}

function openFrameOf(target: DispatchTarget, requestId: string): Record<string, unknown> {
  return { type: 'http-stream-open', sessionId: '0'.repeat(32), ...target, requestId };
}

function createSessionFor(
  ctx: RequestCtx,
  snapshot: PublicPluginSnapshot,
  target: DispatchTarget,
  sessionId: string,
  release: () => void,
  channel: StreamChannel,
) {
  return createPublicHttpSession({
    sessionId,
    pluginId: snapshot.id,
    version: snapshot.version,
    requestId: ctx.requestId,
    method: target.method,
    path: target.path,
    query: target.query,
    headers: target.headers,
    hasBody: target.hasBody,
    rawReq: ctx.rawReq,
    rawRes: ctx.rawRes,
    channel,
    timings: ctx.deps.timings,
    clock: ctx.deps.clock,
    deny: (reason) => denyPublic(ctx.deps, ctx.state, snapshot, reason),
    onFinish: (result) => {
      release();
      recordPublicHttpRequest(ctx.deps, ctx.state, snapshot, target.method, result);
    },
  });
}

async function dispatchSession(
  ctx: RequestCtx,
  snapshot: PublicPluginSnapshot,
  target: DispatchTarget,
): Promise<void> {
  const release = acquireConcurrency(ctx.state, ctx.deps.timings, snapshot.id);
  if (!release) {
    fail(ctx, snapshot, 429, 'plugin_busy', 'plugin_busy', { 'retry-after': '1' });
    return;
  }
  const channel = snapshot.channel as StreamChannel;
  let session = null;
  for (let attempt = 0; attempt < 2 && !session; attempt += 1) {
    const sessionId = newStreamId();
    const candidate = createSessionFor(ctx, snapshot, target, sessionId, release, channel);
    if (channel.register(sessionId, candidate)) session = candidate;
  }
  if (!session) {
    release();
    fail(ctx, snapshot, 503, 'plugin_unavailable', 'plugin_unavailable');
    return;
  }
  session.start();
  await session.done;
}

function methodNotAllowedCore(ctx: RequestCtx): void {
  const parsed = parsePublicHttpTarget(ctx.rawUrl);
  if (!parsed.ok) {
    if (parsed.status === 400) {
      const snapshot = parsed.id ? ctx.deps.resolvePlugin(parsed.id) : null;
      if (snapshot) denyPublic(ctx.deps, ctx.state, snapshot, parsed.reason);
      failDirect(ctx, parsed.status, parsed.code);
      return;
    }
    failDirect(ctx, 405, 'method_not_allowed', { allow: PUBLIC_HTTP_ALLOW });
    return;
  }
  const snapshot = ctx.deps.resolvePlugin(parsed.target.id);
  if (snapshot) {
    if (!checkPluginRates(ctx, snapshot)) return;
    denyPublic(ctx.deps, ctx.state, snapshot, 'method_not_allowed');
  }
  failDirect(ctx, 405, 'method_not_allowed', { allow: PUBLIC_HTTP_ALLOW });
}

function frameworkBadRequestCore(ctx: RequestCtx): void {
  const decision = publicHttpFallbackDecision(ctx.method, ctx.rawUrl, { frameworkError: true });
  const idHint = extractPublicHttpIdHint(ctx.rawUrl);
  const snapshot = idHint ? ctx.deps.resolvePlugin(idHint) : null;
  if (snapshot) {
    const reason: PublicHttpDenyReason =
      decision.code === 'invalid_query' ? 'invalid_query' : 'invalid_path';
    denyPublic(ctx.deps, ctx.state, snapshot, reason);
  }
  failDirect(ctx, decision.status, decision.code);
}

async function dispatchAvailable(
  ctx: RequestCtx,
  snapshot: PublicPluginSnapshot,
  path: string,
  query: PublicQuery,
): Promise<void> {
  const problem = availabilityProblem(snapshot);
  if (problem) {
    fail(ctx, snapshot, problem.status, problem.code, problem.reason);
    return;
  }
  const checked = headerChecks(
    ctx.deps,
    ctx.state,
    ctx.rawReq,
    ctx.rawRes,
    ctx.requestId,
    snapshot,
  );
  if (!checked) return;
  if (
    !bodyChecks(
      ctx.deps,
      ctx.state,
      ctx.rawReq,
      ctx.rawRes,
      ctx.requestId,
      snapshot,
      ctx.method,
      checked.hasBody,
    )
  ) {
    return;
  }
  const target: DispatchTarget = {
    method: ctx.method,
    path,
    query,
    headers: checked.headers,
    hasBody: checked.hasBody,
  };
  if (streamFrameBytes(openFrameOf(target, ctx.requestId)) > STREAM_MAX_FRAME_BYTES) {
    fail(ctx, snapshot, 400, 'invalid_headers', 'invalid_headers');
    return;
  }
  await dispatchSession(ctx, snapshot, target);
}

async function handleCore(ctx: RequestCtx): Promise<void> {
  if (!isPublicHttpPath(ctx.rawUrl)) {
    failDirect(ctx, 404, 'not_found');
    return;
  }
  if (ctx.method === 'OPTIONS') {
    sendPublicOptions(ctx.rawRes, ctx.rawReq, ctx.requestId);
    return;
  }
  if (!checkGlobalRate(ctx)) return;
  if (!PUBLIC_HTTP_METHODS.includes(ctx.method as never)) {
    methodNotAllowedCore(ctx);
    return;
  }
  const parsed = parsePublicHttpTarget(ctx.rawUrl);
  if (!parsed.ok) {
    const snapshot = parsed.id ? ctx.deps.resolvePlugin(parsed.id) : null;
    if (snapshot) denyPublic(ctx.deps, ctx.state, snapshot, parsed.reason);
    failDirect(ctx, parsed.status, parsed.code);
    return;
  }
  const snapshot = ctx.deps.resolvePlugin(parsed.target.id);
  if (!snapshot) {
    failDirect(ctx, 404, 'not_found');
    return;
  }
  if (!checkPluginRates(ctx, snapshot)) return;
  await dispatchAvailable(ctx, snapshot, parsed.target.path, parsed.target.query);
}

function handleFallbackCore(ctx: RequestCtx, frameworkError: boolean): void {
  if (!isPublicHttpPath(ctx.rawUrl)) {
    failDirect(ctx, 404, 'not_found');
    return;
  }
  const supported = PUBLIC_HTTP_METHODS.includes(ctx.method as never);
  if (!checkGlobalRate(ctx)) return;
  if (!supported) {
    methodNotAllowedCore(ctx);
    return;
  }
  if (frameworkError) {
    frameworkBadRequestCore(ctx);
    return;
  }
  failDirect(ctx, 404, 'not_found');
}

export function createPublicHttpController(deps: PublicHttpControllerDeps): PublicHttpController {
  const state = createControlState();
  const effective: PublicHttpControllerDeps & PublicHttpControlDeps = { ...deps };
  const nextRequestId = deps.requestId || newPublicRequestId;
  const ctxOf = (rawReq: PublicHttpRawRequest, rawRes: PublicHttpRawResponse): RequestCtx => {
    const requestId = nextRequestId();
    const method = String(rawReq.method || '').toUpperCase();
    const rawUrl = typeof rawReq.url === 'string' ? rawReq.url : '';
    return makeCtx(effective, state, rawReq, rawRes, requestId, method, rawUrl);
  };
  return {
    async handle(rawReq, rawRes): Promise<void> {
      const ctx = ctxOf(rawReq, rawRes);
      try {
        await handleCore(ctx);
      } catch {
        recover(ctx);
      }
    },
    handleFallback(rawReq, rawRes, frameworkError): void {
      const ctx = ctxOf(rawReq, rawRes);
      try {
        handleFallbackCore(ctx, frameworkError);
      } catch {
        recover(ctx);
      }
    },
    stats: () => ({
      active: state.concurrencyGlobal,
      plugins: state.concurrencyPlugin.size,
    }),
  };
}
