/* 公共路由 handleHttp 会话：启动、IPC 帧分发、请求体泵、取消与清理装配。 */
import { STREAM_MAX_FRAME_BYTES } from './plugin-http-limits.js';
import { createPublicBodyPump } from './public-http-body.js';
import type { PublicBodyPump } from './public-http-body.js';
import { streamFrameBytes } from './stream-frames.js';
import type { StreamCancelReason, StreamFrameHandler } from './stream-frames.js';
import {
  destroyResponse,
  failBeforeHead,
  finalize,
  handleClientAbort,
  handleTimeout,
  protocolError,
  sendCancel,
} from './public-http-session-core.js';
import type { PublicSessionInit, PublicSessionState } from './public-http-session-core.js';
import {
  handleResponseChunk,
  handleResponseEnd,
  handleResponseErrorFrame,
  handleResponseHead,
} from './public-http-session-response.js';

export type {
  PublicHttpRawRequest,
  PublicHttpRawResponse,
  PublicSessionInit,
  PublicSessionResult,
} from './public-http-session-core.js';

export interface PublicHttpSession extends StreamFrameHandler {
  start(): void;
  done: Promise<void>;
}

function handleBodyFrame(state: PublicSessionState, frame: Record<string, unknown>): boolean {
  if (frame.type === 'http-stream-body-pull') {
    const count = frame.count;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 4) {
      protocolError(state, 'bad_pull');
      return true;
    }
    state.bodyPump?.addCredit(count);
    return true;
  }
  if (frame.type === 'http-stream-body-cancel') {
    state.bodyPump?.stop(true);
    state.bodyPump = null;
    return true;
  }
  return false;
}

function dispatchFrame(state: PublicSessionState, frame: Record<string, unknown>): void {
  if (state.finished) return;
  if (streamFrameBytes(frame) > STREAM_MAX_FRAME_BYTES) {
    protocolError(state, 'frame_too_large');
    return;
  }
  const type = String(frame.type || '');
  if (type.startsWith('http-stream-body-') && handleBodyFrame(state, frame)) return;
  if (type === 'http-stream-response-head') handleResponseHead(state, frame);
  else if (type === 'http-stream-response-chunk') handleResponseChunk(state, frame);
  else if (type === 'http-stream-response-end') handleResponseEnd(state);
  else if (type === 'http-stream-response-error') handleResponseErrorFrame(state, frame);
  else protocolError(state, 'unknown_frame');
}

function abortSession(state: PublicSessionState, reason: StreamCancelReason): void {
  if (state.finished) return;
  sendCancel(state, reason);
  if (!state.responseStarted) {
    state.init.deny('plugin_unavailable');
    failBeforeHead(state, 503, 'plugin_unavailable', 'plugin_unavailable');
    return;
  }
  destroyResponse(state);
  finalize(state, 'failed', 'plugin_unavailable', state.status);
}

function bindRawRequest(state: PublicSessionState): void {
  const rawReq = state.init.rawReq;
  const rawRes = state.init.rawRes;
  const onReqAbort = (): void => {
    if (!state.finished) handleClientAbort(state);
  };
  const onResClose = (): void => {
    if (!state.finished) handleClientAbort(state);
  };
  rawReq.on('aborted', onReqAbort);
  rawReq.on('error', onReqAbort);
  rawRes.on('close', onResClose);
  state.listeners.push(() => {
    rawReq.removeListener?.('aborted', onReqAbort);
    rawReq.removeListener?.('error', onReqAbort);
    rawRes.removeListener?.('close', onResClose);
  });
}

function bodyIdleTimeout(state: PublicSessionState): void {
  if (state.finished) return;
  state.init.deny('request_timeout');
  sendCancel(state, 'timeout');
  if (!state.responseStarted) {
    failBeforeHead(state, 408, 'request_timeout', 'request_timeout', {
      connection: 'close',
    });
    return;
  }
  destroyResponse(state);
  finalize(state, 'failed', 'request_timeout', state.status);
}

function bodyOverLimit(state: PublicSessionState): void {
  if (state.finished) return;
  state.init.deny('payload_too_large');
  sendCancel(state, 'client_aborted');
  if (!state.responseStarted) {
    failBeforeHead(state, 413, 'payload_too_large', 'payload_too_large', {
      connection: 'close',
    });
    return;
  }
  destroyResponse(state);
  finalize(state, 'failed', 'payload_too_large', state.status);
}

function createSessionBodyPump(state: PublicSessionState): PublicBodyPump {
  const init = state.init;
  return createPublicBodyPump({
    rawReq: init.rawReq,
    idleMs: init.timings.requestBodyIdleMs,
    totalMs: init.timings.requestBodyTotalMs,
    send: (frame) => init.channel.send({ ...frame, sessionId: init.sessionId }),
    onBytes: (bytes) => {
      state.requestBytes += bytes;
      return state.requestBytes <= init.timings.maxRequestBodyBytes;
    },
    onIdleTimeout: () => bodyIdleTimeout(state),
    onOverLimit: () => bodyOverLimit(state),
    onClientAbort: () => handleClientAbort(state),
  });
}

function startSession(state: PublicSessionState): void {
  const init = state.init;
  bindRawRequest(state);
  state.totalTimer = setTimeout(() => handleTimeout(state), init.timings.totalMs);
  state.totalTimer.unref?.();
  state.firstTimer = setTimeout(() => handleTimeout(state), init.timings.firstByteMs);
  state.firstTimer.unref?.();
  const sent = init.channel.send({
    type: 'http-stream-open',
    sessionId: init.sessionId,
    method: init.method,
    path: init.path,
    query: init.query,
    headers: init.headers,
    requestId: init.requestId,
    hasBody: init.hasBody,
  });
  if (!sent) {
    state.init.deny('plugin_unavailable');
    failBeforeHead(state, 503, 'plugin_unavailable', 'plugin_unavailable');
    return;
  }
  if (init.hasBody) {
    state.bodyPump = createSessionBodyPump(state);
    state.bodyPump.start();
  }
}

function createState(init: PublicSessionInit): PublicSessionState {
  let resolveDone = (): void => undefined;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  return {
    init,
    startedAt: init.clock(),
    responseStarted: false,
    responseEnded: false,
    suppressed: false,
    status: 0,
    expectedSeq: 0,
    requestBytes: 0,
    responseBytes: 0,
    unacked: 0,
    pendingAcks: 0,
    blocked: false,
    drainBound: false,
    firstTimer: null,
    idleTimer: null,
    totalTimer: null,
    bodyPump: null,
    finished: false,
    listeners: [],
    resolveDone: () => resolveDone(),
    done,
  };
}

export function createPublicHttpSession(init: PublicSessionInit): PublicHttpSession {
  const state = createState(init);
  return {
    kind: 'http',
    start: () => startSession(state),
    onFrame: (frame) => dispatchFrame(state, frame),
    onAbort: (reason) => abortSession(state, reason),
    onProtocolError: (detail) => protocolError(state, detail),
    done: state.done,
  };
}
