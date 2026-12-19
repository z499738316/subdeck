/* 公共路由流式会话共享类型与生命周期核心（超时/取消/最终清理/审计回调）。 */
import type { PublicHttpDenyReason, PublicHttpTimings } from './plugin-http-limits.js';
import type { PublicRawRequestLike } from './public-http-headers.js';
import { sendPublicError } from './public-http-errors.js';
import type { PublicRawResponseLike } from './public-http-errors.js';
import type { PublicBodyPump, PublicBodyRawRequest } from './public-http-body.js';
import type { StreamChannel } from './stream-frames.js';
import type { PublicQuery } from './public-http-parse.js';

export interface PublicHttpRawRequest extends PublicRawRequestLike, PublicBodyRawRequest {
  method?: unknown;
  url?: unknown;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
  destroy?(): unknown;
}

export interface PublicHttpRawResponse extends PublicRawResponseLike {
  writableFinished?: boolean;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface PublicSessionInit {
  sessionId: string;
  pluginId: string;
  version: string;
  requestId: string;
  method: string;
  path: string;
  query: PublicQuery;
  headers: Record<string, string>;
  hasBody: boolean;
  rawReq: PublicHttpRawRequest;
  rawRes: PublicHttpRawResponse;
  channel: StreamChannel;
  timings: PublicHttpTimings;
  clock: () => number;
  deny(reason: PublicHttpDenyReason): void;
  onFinish(result: PublicSessionResult): void;
}

export interface PublicSessionResult {
  status: number;
  result: 'ok' | 'failed' | 'aborted';
  errorCategory: string;
  durationMs: number;
  requestBytes: number;
  responseBytes: number;
}

export interface PublicSessionState {
  init: PublicSessionInit;
  startedAt: number;
  responseStarted: boolean;
  responseEnded: boolean;
  suppressed: boolean;
  status: number;
  expectedSeq: number;
  requestBytes: number;
  responseBytes: number;
  unacked: number;
  pendingAcks: number;
  blocked: boolean;
  drainBound: boolean;
  firstTimer: NodeJS.Timeout | null;
  idleTimer: NodeJS.Timeout | null;
  totalTimer: NodeJS.Timeout | null;
  bodyPump: PublicBodyPump | null;
  finished: boolean;
  listeners: Array<() => void>;
  resolveDone: () => void;
  done: Promise<void>;
}

export function clearTimer(timer: NodeJS.Timeout | null): void {
  if (timer) clearTimeout(timer);
}

export function removeListeners(state: PublicSessionState): void {
  for (const dispose of state.listeners.splice(0)) dispose();
}

export function finalize(
  state: PublicSessionState,
  result: PublicSessionResult['result'],
  errorCategory: string,
  status: number,
): void {
  if (state.finished) return;
  state.finished = true;
  clearTimer(state.firstTimer);
  clearTimer(state.idleTimer);
  clearTimer(state.totalTimer);
  state.firstTimer = null;
  state.idleTimer = null;
  state.totalTimer = null;
  state.bodyPump?.stop(false);
  state.bodyPump = null;
  removeListeners(state);
  state.init.channel.unregister(state.init.sessionId);
  state.init.onFinish({
    status,
    result,
    errorCategory,
    durationMs: Math.max(0, state.init.clock() - state.startedAt),
    requestBytes: state.requestBytes,
    responseBytes: state.responseBytes,
  });
  state.resolveDone();
}

export function sendCancel(
  state: PublicSessionState,
  reason: 'client_aborted' | 'timeout' | 'plugin_stop' | 'plugin_unavailable' | 'host_shutdown',
): void {
  if (!state.init.channel.isAlive()) return;
  state.init.channel.send({
    type: 'http-stream-cancel',
    sessionId: state.init.sessionId,
    reason,
  });
}

export function destroyResponse(state: PublicSessionState): void {
  try {
    state.init.rawRes.destroy();
  } catch {
    /* 连接已关闭 */
  }
}

export function failBeforeHead(
  state: PublicSessionState,
  status: number,
  code: string,
  category: string,
  extra: Record<string, string> = {},
): void {
  sendPublicError(state.init.rawRes, state.init.rawReq, status, code, state.init.requestId, extra);
  const hasBody = state.init.hasBody;
  finalize(state, 'failed', category, status);
  if (hasBody) closeRequestAfterResponse(state);
}

/** 未发头或提前结束响应后回收请求体：发完响应即销毁 rawReq，避免连接挂到 Node 默认 requestTimeout。 */
export function closeRequestAfterResponse(state: PublicSessionState): void {
  const rawReq = state.init.rawReq;
  const rawRes = state.init.rawRes;
  let closed = false;
  let timer: NodeJS.Timeout | null = null;
  const close = (): void => {
    if (closed) return;
    closed = true;
    if (timer) clearTimeout(timer);
    timer = null;
    try {
      rawReq.destroy?.();
    } catch {
      /* 连接已关闭 */
    }
  };
  if (rawRes.writableFinished === true) {
    close();
    return;
  }
  if (typeof rawRes.once === 'function') {
    rawRes.once('finish', close);
    rawRes.once('close', close);
    timer = setTimeout(close, 1000);
    timer.unref?.();
  } else {
    close();
  }
}

export function protocolError(state: PublicSessionState, detail: string): void {
  if (state.finished) return;
  void detail;
  sendCancel(state, 'plugin_unavailable');
  if (!state.responseStarted) {
    failBeforeHead(state, 500, 'plugin_error', 'invalid_response');
    return;
  }
  destroyResponse(state);
  finalize(state, 'failed', 'invalid_response', state.status);
}

export function handlePluginError(state: PublicSessionState, category: string): void {
  if (state.finished) return;
  if (!state.responseStarted) {
    failBeforeHead(state, 500, 'plugin_error', category);
    return;
  }
  destroyResponse(state);
  finalize(state, 'failed', category, state.status);
}

export function handleClientAbort(state: PublicSessionState): void {
  if (state.finished) return;
  sendCancel(state, 'client_aborted');
  destroyResponse(state);
  finalize(state, 'aborted', 'client_aborted', state.responseStarted ? state.status : 0);
}

export function handleTimeout(state: PublicSessionState, category = 'plugin_timeout'): void {
  if (state.finished) return;
  sendCancel(state, 'timeout');
  if (!state.responseStarted) {
    failBeforeHead(state, 504, 'plugin_timeout', category);
    return;
  }
  destroyResponse(state);
  finalize(state, 'failed', category, state.status);
}

export function armIdle(state: PublicSessionState): void {
  clearTimer(state.idleTimer);
  state.idleTimer = setTimeout(() => handleTimeout(state), state.init.timings.responseIdleMs);
  state.idleTimer.unref?.();
}
