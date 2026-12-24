import {
  assertSafeTarget,
  createStageBudget,
  discardBody,
  endpointTimeout,
  isTimeout,
  raceBudget,
  toUpstreamError,
  UpstreamError,
} from './upstream-http.js';
import type { DeadlineBudget, UpstreamResponse, UpstreamStreamReader } from './upstream-http.js';
import { parseJsonMessage, parseSseBlock, requestHeaders } from './messages.js';
import type { SseEvent } from './messages.js';
import type { SseSession } from './session-sse.js';

/** 未闭合 SSE 缓冲在单事件上限之外允许的余量（容纳 data:/event:/id: 前缀与换行）。 */
const SSE_BUFFER_SLACK = 64 * 1024;

/** endpoint latch 上下文（generation 用于关闭竞态判定）。 */
interface EndpointLatchContext {
  generation: number;
  settleEndpoint: (err?: unknown) => void;
  controller: AbortController;
}

function createEndpointLatch(generation: number, controller: AbortController) {
  let settled = false;
  let resolveEndpoint: () => void;
  let rejectEndpoint: (err: unknown) => void;
  const endpointReady = new Promise<void>((resolve, reject) => {
    resolveEndpoint = resolve;
    rejectEndpoint = reject;
  });
  const settleEndpoint = (err?: unknown) => {
    if (settled) return;
    settled = true;
    if (err) rejectEndpoint(err);
    else resolveEndpoint();
  };
  const endpointAborted = endpointTimeout(controller.signal);
  return { ctx: { generation, settleEndpoint, controller }, endpointReady, endpointAborted };
}

function dispatchResponseMessage(session: SseSession, parsed: SseEvent) {
  const message = parseJsonMessage(parsed.data);
  if (!message) return;
  const waiter = session.pending.get(message.id);
  if (waiter) {
    session.pending.delete(message.id);
    session.reconnectUsed = 0;
    waiter.resolve(message);
  }
}

function failStream(session: SseSession, ctx: EndpointLatchContext, error: UpstreamError) {
  session.postUrl = '';
  session.streamFatal = { generation: ctx.generation, error };
  ctx.settleEndpoint(error);
  try {
    ctx.controller.abort();
  } catch {
    /* ignore */
  }
  return { stop: true };
}

/** 读取 streamFatal：跨 await 读取按声明类型（规避本函数内赋 null 导致的收窄）。 */
function streamFatalOf(session: SseSession) {
  return session.streamFatal;
}

/** 拼接 \n\n 前的未闭合缓冲上限：超限按上游响应过大失败并中止事件流。 */
function enforceSseBufferLimit(session: SseSession, ctx: EndpointLatchContext, buffer: string) {
  const limit = session.deps.MCP_UPSTREAM_SSE_EVENT_LIMIT + SSE_BUFFER_SLACK;
  if (buffer.length <= limit) return null;
  return failStream(
    session,
    ctx,
    new UpstreamError('upstream_response_too_large', '上游 SSE 事件超过 1 MB'),
  );
}

export interface SseLineState {
  buffer: string;
  pendingCr: boolean;
}

/** 跨块换行归一：LF/CRLF/CR 统一为 LF，处理分块边界上的 CRLF 与末尾 CR。 */
export function appendSseText(state: SseLineState, text: string) {
  if (!text) return;
  let index = 0;
  if (state.pendingCr) {
    if (text[0] === '\n') index = 1;
    state.pendingCr = false;
  }
  let out = '';
  for (; index < text.length; index += 1) {
    const ch = text[index];
    if (ch === '\r') {
      out += '\n';
      if (index === text.length - 1) state.pendingCr = true;
      else if (text[index + 1] === '\n') index += 1;
    } else {
      out += ch;
    }
  }
  if (out) state.buffer += out;
}

/** 事件 id 不可信：拒绝控制字符与超长值，避免重连请求头注入。 */
function sanitizeSseId(value: unknown) {
  const id = String(value ?? '');
  if (!id || id.length > 1024) return '';
  if (/\p{Cc}/u.test(id)) return '';
  return id;
}

async function drainSseBlocks(session: SseSession, ctx: EndpointLatchContext, state: SseLineState) {
  let index = state.buffer.indexOf('\n\n');
  while (index !== -1) {
    const block = state.buffer.slice(0, index);
    state.buffer = state.buffer.slice(index + 2);
    index = state.buffer.indexOf('\n\n');
    const result = await handleSseBlock(session, block, ctx);
    if (result?.stop) return result;
  }
  return enforceSseBufferLimit(session, ctx, state.buffer);
}

async function flushSseTail(
  session: SseSession,
  ctx: EndpointLatchContext,
  state: SseLineState,
  decoder: TextDecoder,
) {
  appendSseText(state, decoder.decode());
  const leftover = state.buffer;
  state.buffer = '';
  if (!leftover.trim()) return null;
  return handleSseBlock(session, leftover, ctx);
}

async function handleEndpointEvent(
  session: SseSession,
  parsed: SseEvent,
  ctx: EndpointLatchContext,
) {
  let endpointError: UpstreamError | null = null;
  let nextUrl = '';
  try {
    nextUrl = new URL(parsed.data, session.target).toString();
    // endpoint 事件等同于新的上游地址，必须重新校验，防止 SSRF。
    await assertSafeTarget(nextUrl, {
      allowPrivate: session.config.allowPrivate,
      protocols: ['http:', 'https:'],
    });
  } catch (err) {
    endpointError =
      err instanceof UpstreamError
        ? err
        : new UpstreamError('upstream_protocol_error', '上游 endpoint 事件不合法');
  }
  if (endpointError) return failStream(session, ctx, endpointError);
  session.postUrl = nextUrl;
  if (ctx.generation === session.streamGeneration) session.streamActive = true;
  ctx.settleEndpoint();
  return null;
}

function handleOversizeEvent(session: SseSession, parsed: SseEvent, ctx: EndpointLatchContext) {
  if (parsed.data.length <= session.deps.MCP_UPSTREAM_SSE_EVENT_LIMIT) return null;
  session.postUrl = '';
  session.streamFatal = {
    generation: ctx.generation,
    error: new UpstreamError('upstream_response_too_large', '上游 SSE 事件超过 1 MB'),
  };
  ctx.settleEndpoint(session.streamFatal.error);
  try {
    ctx.controller.abort();
  } catch {
    /* ignore */
  }
  return { stop: true };
}

async function handleSseBlock(session: SseSession, block: string, ctx: EndpointLatchContext) {
  const parsed = parseSseBlock(block);
  const id = sanitizeSseId(parsed.id);
  if (id) session.lastEventId = id;
  if (!parsed.data) return null;
  const oversized = handleOversizeEvent(session, parsed, ctx);
  if (oversized?.stop) return oversized;
  if (parsed.event === 'endpoint') {
    const result = await handleEndpointEvent(session, parsed, ctx);
    if (result?.stop) return result;
    return null;
  }
  // 仅默认/标准 message 事件承载 JSON-RPC 响应；未知事件类型忽略。
  if (parsed.event && parsed.event !== 'message') return null;
  dispatchResponseMessage(session, parsed);
  return null;
}

function pumpSseStream(
  session: SseSession,
  reader: UpstreamStreamReader,
  ctx: EndpointLatchContext,
): Promise<void> {
  return (async () => {
    const decoder = new TextDecoder();
    const state: SseLineState = { buffer: '', pendingCr: false };
    const signal = ctx.controller.signal;
    let onAbort: (() => void) | null = null;
    const aborted = new Promise<never>((_, reject) => {
      if (signal.aborted) {
        reject(new UpstreamError('upstream_timeout', '上游连接超时'));
        return;
      }
      onAbort = () => reject(new UpstreamError('upstream_timeout', '上游连接超时'));
      signal.addEventListener('abort', onAbort, { once: true });
    });
    aborted.catch((): null => null);
    try {
      while (true) {
        const { done, value } = await Promise.race([reader.read(), aborted]);
        if (done) break;
        appendSseText(state, decoder.decode(value, { stream: true }));
        const drained = await drainSseBlocks(session, ctx, state);
        if (drained?.stop) return;
      }
      const tail = await flushSseTail(session, ctx, state, decoder);
      if (tail?.stop) return;
    } catch {
      // 读流异常交由 finish 统一收敛；close() 已拒绝 pending。
      if (session.closed || signal.aborted) {
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
      }
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
      if (ctx.generation === session.streamGeneration) session.streamActive = false;
      ctx.settleEndpoint(
        new UpstreamError('upstream_unavailable', '上游事件流在 endpoint 事件前断开'),
      );
      try {
        session.handleStreamFinished(ctx.generation);
      } catch {
        /* 清理阶段的异常不影响调用方 */
      }
    }
  })();
}

async function openResponseReader(
  session: SseSession,
  response: UpstreamResponse,
): Promise<UpstreamStreamReader> {
  if (response.status < 200 || response.status >= 300) {
    await discardBody(response);
    throw new UpstreamError('upstream_unavailable', `上游事件流返回 HTTP ${response.status}`);
  }
  if (!String(response.headers.get('content-type') || '').includes('text/event-stream')) {
    await discardBody(response);
    throw new UpstreamError('upstream_protocol_error', '上游没有返回事件流');
  }
  const reader = response.body?.getReader();
  if (!reader) {
    await discardBody(response);
    throw new UpstreamError('upstream_protocol_error', '上游事件流为空');
  }
  return reader;
}

export async function openSseStream(
  session: SseSession,
  timeoutMs: number,
  reconnecting: unknown,
  budget?: DeadlineBudget,
) {
  if (session.closed) throw new UpstreamError('upstream_unavailable', '上游连接已关闭');
  const fetchImpl = session.deps.fetchImpl;
  if (typeof fetchImpl !== 'function') {
    throw new UpstreamError('upstream_unavailable', '缺少上游 fetch 实现');
  }
  const generation = ++session.streamGeneration;
  session.streamActive = false;
  session.streamFatal = null;
  const stage = createStageBudget(session.deps, timeoutMs, budget);
  const controller = stage.controller;
  session.streamController = controller;
  const { ctx, endpointReady, endpointAborted } = createEndpointLatch(generation, controller);
  const timeoutError = () => new UpstreamError('upstream_timeout', '上游连接超时');
  try {
    if (controller.signal.aborted) throw timeoutError();
    const headers = requestHeaders(session.deps, session.config, { accept: 'text/event-stream' });
    if (reconnecting && session.lastEventId) headers['last-event-id'] = session.lastEventId;
    // 事件流（含重连）每次建流前都重新校验并固定该次地址。
    const target = await raceBudget(
      controller.signal,
      assertSafeTarget(session.target, {
        allowPrivate: session.config.allowPrivate,
        protocols: ['http:', 'https:'],
        lookup: session.deps.dnsLookup,
      }),
      timeoutError,
    );
    const response = await raceBudget(
      controller.signal,
      fetchImpl(target, { headers, redirect: 'manual', signal: controller.signal }),
      timeoutError,
    );
    if (controller.signal.aborted) throw timeoutError();
    const reader = await openResponseReader(session, response);
    controller.signal.addEventListener(
      'abort',
      () => {
        reader.cancel().catch((): null => null);
      },
      { once: true },
    );
    session.pump = pumpSseStream(session, reader, ctx);
    await Promise.race([endpointReady, endpointAborted]);
    const fatal = streamFatalOf(session);
    if (fatal && fatal.generation === generation) throw fatal.error;
    return session;
  } catch (err) {
    if (isTimeout(err)) throw timeoutError();
    if (controller.signal.aborted && !(err instanceof UpstreamError)) throw timeoutError();
    throw toUpstreamError(err);
  } finally {
    stage.done();
  }
}
