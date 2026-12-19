/* host.http.stream 宿主流会话：取数、响应头返回、拉取驱动的响应块帧、超时/取消/清理与审计结果。 */
import { responseHeaders } from './outbound-client-request.js';
import {
  abortCategoryFor,
  encodeStreamChunk,
  sliceStreamChunks,
  type StreamCancelReason,
  type StreamFrameHandler,
} from './stream-frames.js';
import type { OutboundSessionInit, OutboundStreamResult } from './outbound-stream-request.js';
import { createOutboundRequestBody } from './outbound-stream-body.js';
import type { OutboundRequestBody } from './outbound-stream-body.js';
import { fetchStreamWithRedirects } from './outbound-stream-fetch.js';
import { STREAM_WINDOW_CHUNKS } from './plugin-http-limits.js';

export interface OutboundStreamSession extends StreamFrameHandler {
  start(): Promise<{ status: number; headers: Record<string, string> }>;
  bodyBytes(): number;
}

interface OutboundSessionState {
  init: OutboundSessionInit;
  startedAt: number;
  controller: AbortController;
  requestBody: OutboundRequestBody | null;
  bodyFailure: string | null;
  reader: ReadableStreamDefaultReader<Uint8Array> | null;
  headersResolved: boolean;
  upstreamStatus: number;
  requestBytes: number;
  responseBytes: number;
  nextSeq: number;
  pullCredits: number;
  pendingPieces: Buffer[];
  pumping: boolean;
  finished: boolean;
  headTimer: NodeJS.Timeout | null;
  watchdogTimer: NodeJS.Timeout | null;
  totalTimer: NodeJS.Timeout | null;
  resolveStart: (value: { status: number; headers: Record<string, string> }) => void;
  rejectStart: (error: Error) => void;
}

function streamFail(code: string, message?: string): Error & { code?: string } {
  const error = new Error(message || code) as Error & { code?: string };
  error.code = code;
  return error;
}

function clearSessionTimers(state: OutboundSessionState): void {
  if (state.headTimer) clearTimeout(state.headTimer);
  if (state.watchdogTimer) clearTimeout(state.watchdogTimer);
  if (state.totalTimer) clearTimeout(state.totalTimer);
  state.headTimer = null;
  state.watchdogTimer = null;
  state.totalTimer = null;
}

function sendSessionFrame(
  state: OutboundSessionState,
  type: string,
  extra: Record<string, unknown> = {},
): void {
  if (!state.init.channel.isAlive()) return;
  state.init.channel.send({ type, sessionId: state.init.sessionId, ...extra });
}

function finishOutbound(
  state: OutboundSessionState,
  result: OutboundStreamResult['result'],
  errorCategory: string,
  status: number,
): void {
  if (state.finished) return;
  state.finished = true;
  clearSessionTimers(state);
  const requestBytes = state.requestBytes || state.requestBody?.bytes() || 0;
  state.requestBytes = requestBytes;
  try {
    state.requestBody?.stop();
  } catch {
    /* 忽略 */
  }
  state.requestBody = null;
  if (result !== 'ok') {
    try {
      state.controller.abort();
    } catch {
      /* 已中止 */
    }
    try {
      void Promise.resolve(state.reader?.cancel()).catch(() => undefined);
    } catch {
      /* 已关闭 */
    }
  }
  state.init.channel.unregister(state.init.sessionId);
  if (!state.headersResolved) {
    state.headersResolved = true;
    const code =
      errorCategory === 'invalid_params'
        ? 'invalid_params'
        : errorCategory === 'internal'
          ? 'internal'
          : 'network_denied';
    const message =
      code === 'invalid_params'
        ? '参数不合法'
        : code === 'internal'
          ? '服务暂时不可用'
          : '网络访问被拒绝';
    state.rejectStart(streamFail(code, message));
  }
  state.init.onFinish({
    status: Math.max(0, Math.min(599, status)),
    result,
    errorCategory,
    durationMs: Math.max(0, state.init.clock() - state.startedAt),
    requestBytes,
    responseBytes: state.responseBytes,
  });
}

function failWithFrame(state: OutboundSessionState, errorCategory: string): void {
  if (state.finished) return;
  sendSessionFrame(state, 'outbound-stream-error', { category: 'network_denied' });
  finishOutbound(state, 'failed', errorCategory, state.upstreamStatus);
}

function armWatchdog(state: OutboundSessionState): void {
  if (state.watchdogTimer) clearTimeout(state.watchdogTimer);
  state.watchdogTimer = setTimeout(
    () => failWithFrame(state, 'network_denied'),
    state.init.timings.stallMs,
  );
  state.watchdogTimer.unref?.();
}

function handleBodyFailure(state: OutboundSessionState, category: string): void {
  if (state.finished) return;
  state.bodyFailure = category;
  if (!state.headersResolved) {
    try {
      state.controller.abort();
    } catch {
      /* 已中止 */
    }
    return;
  }
  failWithFrame(state, category);
}

function stopRequestBodyForResponse(state: OutboundSessionState): void {
  if (!state.requestBody) return;
  state.requestBytes = state.requestBody.bytes();
  try {
    state.requestBody.stop();
  } catch {
    /* 忽略 */
  }
  state.requestBody = null;
}

function resolveHeadersFrame(
  state: OutboundSessionState,
  response: Response,
  finalMethod: string,
): void {
  if (state.finished) {
    try {
      void Promise.resolve(response.body?.cancel()).catch(() => undefined);
    } catch {
      /* 已取消 */
    }
    return;
  }
  if (state.headTimer) clearTimeout(state.headTimer);
  state.headTimer = null;
  stopRequestBodyForResponse(state);
  state.upstreamStatus = response.status;
  const headers = responseHeaders(response);
  state.responseBytes = 0;
  const empty =
    finalMethod === 'HEAD' || response.status === 204 || response.status === 304 || !response.body;
  if (!empty && response.body) state.reader = response.body.getReader();
  state.headersResolved = true;
  state.resolveStart({ status: response.status, headers });
  if (empty) {
    sendSessionFrame(state, 'outbound-stream-end');
    finishOutbound(state, 'ok', 'none', response.status);
    return;
  }
  armWatchdog(state);
}

async function runFetch(state: OutboundSessionState): Promise<void> {
  const init = state.init;
  const hooks = {
    signal: state.controller.signal,
    maxRedirects: init.timings.maxRedirects,
    permissions: init.plugin.permissions,
    deps: init.deps,
    body: state.requestBody ? state.requestBody.stream : null,
    hasBody: init.parsed.hasBody,
    onBodyDropped: () => stopRequestBodyForResponse(state),
  };
  try {
    const result = await fetchStreamWithRedirects(init.parsed, hooks);
    resolveHeadersFrame(state, result.response, result.finalMethod);
  } catch (err) {
    if (state.finished) return;
    const extraCode = (err as { extra?: { code?: string } })?.extra?.code;
    const code =
      extraCode === 'invalid_params'
        ? 'invalid_params'
        : extraCode === 'network_denied'
          ? 'network_denied'
          : 'internal';
    const category = state.bodyFailure || code;
    if (category === 'network_denied' || category === 'invalid_params') {
      state.init.deny(category);
    }
    finishOutbound(state, 'failed', category, 0);
  }
}

async function pumpResponses(state: OutboundSessionState): Promise<void> {
  if (state.pumping || state.finished) return;
  state.pumping = true;
  try {
    while (!state.finished) {
      if (state.pendingPieces.length > 0 && state.pullCredits <= 0) return;
      if (state.pendingPieces.length === 0) {
        if (state.pullCredits <= 0 || !state.reader) return;
        let result: ReadableStreamReadResult<Uint8Array>;
        try {
          result = await state.reader.read();
        } catch {
          if (!state.finished) failWithFrame(state, 'network_denied');
          return;
        }
        if (state.finished) return;
        if (result.done) {
          sendSessionFrame(state, 'outbound-stream-end');
          finishOutbound(state, 'ok', 'none', state.upstreamStatus);
          return;
        }
        armWatchdog(state);
        state.pendingPieces.push(...sliceStreamChunks(Buffer.from(result.value)));
      }
      while (state.pendingPieces.length > 0 && state.pullCredits > 0 && !state.finished) {
        const piece = state.pendingPieces.shift() as Buffer;
        state.pullCredits -= 1;
        state.responseBytes += piece.length;
        if (state.responseBytes > state.init.timings.maxResponseBytes) {
          failWithFrame(state, 'network_denied');
          return;
        }
        const seq = state.nextSeq;
        state.nextSeq += 1;
        armWatchdog(state);
        sendSessionFrame(state, 'outbound-stream-chunk', {
          seq,
          data: encodeStreamChunk(piece),
        });
      }
    }
  } finally {
    state.pumping = false;
  }
}

function handlePullFrame(state: OutboundSessionState, frame: Record<string, unknown>): void {
  const count = frame.count;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 4) {
    failWithFrame(state, 'invalid_params');
    return;
  }
  if (state.pullCredits + count > STREAM_WINDOW_CHUNKS) {
    failWithFrame(state, 'invalid_params');
    return;
  }
  state.pullCredits += count;
  armWatchdog(state);
  void pumpResponses(state);
}

function abortOutbound(state: OutboundSessionState, reason: string): void {
  if (state.finished) return;
  finishOutbound(state, 'aborted', abortCategoryFor(reason), state.upstreamStatus);
}

function beginOutboundTimers(state: OutboundSessionState): void {
  state.totalTimer = setTimeout(() => {
    if (state.finished) return;
    if (state.headersResolved) failWithFrame(state, 'network_denied');
    else finishOutbound(state, 'failed', 'network_denied', 0);
  }, state.init.timings.totalMs);
  state.totalTimer.unref?.();
  state.headTimer = setTimeout(
    () => finishOutbound(state, 'failed', 'network_denied', 0),
    state.init.timings.headTimeoutMs,
  );
  state.headTimer.unref?.();
}

function beginOutbound(
  state: OutboundSessionState,
  startPromise: Promise<{ status: number; headers: Record<string, string> }>,
): Promise<{ status: number; headers: Record<string, string> }> {
  beginOutboundTimers(state);
  if (state.init.parsed.hasBody) {
    state.requestBody = createOutboundRequestBody({
      sessionId: state.init.sessionId,
      channel: state.init.channel,
      timings: state.init.timings,
      onFailure: (category) => handleBodyFailure(state, category),
    });
  }
  void runFetch(state);
  return startPromise;
}

function dispatchOutboundFrame(state: OutboundSessionState, frame: Record<string, unknown>): void {
  if (state.finished) return;
  const type = String(frame.type || '');
  if (type.startsWith('outbound-stream-body-')) {
    state.requestBody?.onFrame(frame);
    return;
  }
  if (type === 'outbound-stream-pull') {
    if (state.headersResolved) handlePullFrame(state, frame);
    return;
  }
  if (type === 'outbound-stream-abort') {
    abortOutbound(state, 'client_aborted');
    return;
  }
  failWithFrame(state, 'invalid_params');
}

export function createOutboundStreamSession(init: OutboundSessionInit): OutboundStreamSession {
  let resolveStart: (value: { status: number; headers: Record<string, string> }) => void = () =>
    undefined;
  let rejectStart: (error: Error) => void = () => undefined;
  const startPromise = new Promise<{ status: number; headers: Record<string, string> }>(
    (resolve, reject) => {
      resolveStart = resolve;
      rejectStart = reject;
    },
  );
  const state: OutboundSessionState = {
    init,
    startedAt: init.clock(),
    controller: new AbortController(),
    requestBody: null,
    bodyFailure: null,
    reader: null,
    headersResolved: false,
    upstreamStatus: 0,
    requestBytes: 0,
    responseBytes: 0,
    nextSeq: 0,
    pullCredits: 0,
    pendingPieces: [],
    pumping: false,
    finished: false,
    headTimer: null,
    watchdogTimer: null,
    totalTimer: null,
    resolveStart: (value) => resolveStart(value),
    rejectStart: (error) => rejectStart(error),
  };
  return {
    kind: 'outbound',
    start: () => beginOutbound(state, startPromise),
    onFrame: (frame) => dispatchOutboundFrame(state, frame),
    onAbort: (reason: StreamCancelReason) => {
      if (state.finished) return;
      finishOutbound(state, 'aborted', abortCategoryFor(reason), state.upstreamStatus);
    },
    onProtocolError: () => {
      if (!state.finished) failWithFrame(state, 'invalid_params');
    },
    bodyBytes: () => state.responseBytes,
  };
}
