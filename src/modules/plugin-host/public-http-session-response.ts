/* 公共路由响应写入：宿主固定头、插件响应头白名单、信用窗口与流式块/结束处理。 */
import { STREAM_WINDOW_CHUNKS } from './plugin-http-limits.js';
import { basePublicResponseHeaders, validatePluginResponseHeaders } from './public-http-headers.js';
import { decodeStreamChunk } from './stream-frames.js';
import {
  armIdle,
  clearTimer,
  destroyResponse,
  failBeforeHead,
  finalize,
  handlePluginError,
  protocolError,
  sendCancel,
  type PublicSessionState,
} from './public-http-session-core.js';

function buildSuccessHeaders(
  state: PublicSessionState,
  status: number,
  pluginHeaders: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = { ...pluginHeaders };
  if (!headers['content-type'] && status !== 204 && status !== 304) {
    headers['content-type'] = 'application/octet-stream';
  }
  return { ...headers, ...basePublicResponseHeaders(state.init.rawReq, state.init.requestId) };
}

export function startResponse(
  state: PublicSessionState,
  status: number,
  pluginHeaders: Record<string, string>,
): boolean {
  if (state.responseStarted || state.finished) {
    protocolError(state, 'duplicate_head');
    return false;
  }
  const headers = buildSuccessHeaders(state, status, pluginHeaders);
  try {
    state.init.rawRes.writeHead(status, headers);
    state.init.rawRes.flushHeaders?.();
  } catch {
    if (!state.init.rawRes.headersSent) {
      failBeforeHead(state, 500, 'plugin_error', 'plugin_error');
    } else {
      destroyResponse(state);
      finalize(state, 'failed', 'plugin_error', status);
    }
    return false;
  }
  state.responseStarted = true;
  state.status = status;
  if (state.init.method === 'HEAD' || status === 204 || status === 304) state.suppressed = true;
  clearTimer(state.firstTimer);
  state.firstTimer = null;
  armIdle(state);
  return true;
}

function ackChunks(state: PublicSessionState, count: number): void {
  if (count <= 0 || state.finished) return;
  state.unacked = Math.max(0, state.unacked - count);
  if (state.init.channel.isAlive()) {
    state.init.channel.send({
      type: 'http-stream-window',
      sessionId: state.init.sessionId,
      credit: count,
    });
  }
}

function bindDrain(state: PublicSessionState): void {
  if (state.drainBound) return;
  state.drainBound = true;
  state.init.rawRes.once('drain', () => {
    state.drainBound = false;
    state.blocked = false;
    const count = state.pendingAcks;
    state.pendingAcks = 0;
    ackChunks(state, count);
  });
}

function writeResponseChunk(state: PublicSessionState, buffer: Buffer): void {
  if (state.suppressed) {
    ackChunks(state, 1);
    return;
  }
  let ok: boolean;
  try {
    ok = state.init.rawRes.write(buffer) !== false;
  } catch {
    destroyResponse(state);
    finalize(state, 'failed', 'plugin_error', state.status);
    return;
  }
  if (ok) ackChunks(state, 1);
  else {
    state.blocked = true;
    state.pendingAcks += 1;
    bindDrain(state);
  }
}

export function handleResponseHead(
  state: PublicSessionState,
  frame: Record<string, unknown>,
): void {
  if (state.responseStarted || state.responseEnded) {
    protocolError(state, 'duplicate_head');
    return;
  }
  const status = frame.status;
  if (typeof status !== 'number' || !Number.isInteger(status) || status < 200 || status > 599) {
    protocolError(state, 'bad_status');
    return;
  }
  const validated = validatePluginResponseHeaders(frame.headers);
  if (!validated.ok) {
    protocolError(state, 'bad_headers');
    return;
  }
  startResponse(state, status, validated.headers);
}

export function handleResponseChunk(
  state: PublicSessionState,
  frame: Record<string, unknown>,
): void {
  if (state.responseEnded) {
    protocolError(state, 'chunk_after_end');
    return;
  }
  if (frame.seq !== state.expectedSeq) {
    protocolError(state, 'bad_seq');
    return;
  }
  const buffer = decodeStreamChunk(frame.data);
  if (!buffer) {
    protocolError(state, 'bad_chunk');
    return;
  }
  state.expectedSeq += 1;
  if (!state.responseStarted && !startResponse(state, 200, {})) return;
  if (state.unacked >= STREAM_WINDOW_CHUNKS) {
    protocolError(state, 'credit_overflow');
    return;
  }
  state.unacked += 1;
  state.responseBytes += buffer.length;
  if (state.responseBytes > state.init.timings.maxResponseBytes) {
    sendCancel(state, 'timeout');
    destroyResponse(state);
    finalize(state, 'failed', 'plugin_error', state.status);
    return;
  }
  armIdle(state);
  writeResponseChunk(state, buffer);
}

export function handleResponseEnd(state: PublicSessionState): void {
  if (state.responseEnded || state.finished) return;
  if (!state.responseStarted && !startResponse(state, 200, {})) return;
  state.responseEnded = true;
  state.bodyPump?.stop(true);
  state.bodyPump = null;
  try {
    state.init.rawRes.end();
  } catch {
    /* 连接已关闭 */
  }
  finalize(state, 'ok', 'none', state.status);
}

export function handleResponseErrorFrame(
  state: PublicSessionState,
  frame: Record<string, unknown>,
): void {
  handlePluginError(
    state,
    frame.category === 'invalid_response' ? 'invalid_response' : 'plugin_error',
  );
}
