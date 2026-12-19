/* host.http.stream 请求体：IPC 块 → 上游 ReadableStream（信用窗口 4 块、≤32 MiB、idle/总超时）。 */
import type { HttpStreamTimings } from './plugin-http-limits.js';
import { STREAM_WINDOW_CHUNKS } from './plugin-http-limits.js';
import { decodeStreamChunk, STREAM_ID_PATTERN } from './stream-frames.js';
import type { StreamChannel } from './stream-frames.js';

type BodyResult =
  { kind: 'chunk'; chunk: Uint8Array } | { kind: 'done' } | { kind: 'error'; error: Error };

export interface OutboundRequestBodyOptions {
  sessionId: string;
  channel: StreamChannel;
  timings: HttpStreamTimings;
  onFailure: (category: string) => void;
}

export interface OutboundRequestBody {
  stream: ReadableStream<Uint8Array>;
  onFrame(frame: Record<string, unknown>): boolean;
  stop(): void;
  bytes(): number;
}

interface BodyState {
  options: OutboundRequestBodyOptions;
  queue: Buffer[];
  waiters: Array<(result: BodyResult) => void>;
  expectedSeq: number;
  credit: number;
  bytes: number;
  ended: boolean;
  errored: boolean;
  stopped: boolean;
  controller: ReadableStreamDefaultController<Uint8Array> | null;
  idleTimer: NodeJS.Timeout | null;
  totalTimer: NodeJS.Timeout | null;
}

function bodyError(message: string): Error {
  const error = new Error(message) as Error & { code?: string };
  error.code = 'invalid_params';
  return error;
}

function clearBodyTimers(state: BodyState): void {
  if (state.idleTimer) clearTimeout(state.idleTimer);
  if (state.totalTimer) clearTimeout(state.totalTimer);
  state.idleTimer = null;
  state.totalTimer = null;
}

function wakeBodyWaiters(state: BodyState, result: BodyResult): void {
  for (const waiter of state.waiters.splice(0)) waiter(result);
}

function failBody(state: BodyState, category: string): void {
  if (state.stopped || state.errored) return;
  state.errored = true;
  clearBodyTimers(state);
  state.queue.length = 0;
  wakeBodyWaiters(state, { kind: 'error', error: bodyError(category) });
  if (state.options.channel.isAlive()) {
    state.options.channel.send({
      type: 'outbound-stream-body-cancel',
      sessionId: state.options.sessionId,
    });
  }
  state.options.onFailure(category);
}

function armBodyIdle(state: BodyState): void {
  if (state.idleTimer) clearTimeout(state.idleTimer);
  state.idleTimer = setTimeout(
    () => failBody(state, 'network_denied'),
    state.options.timings.requestBodyIdleMs,
  );
  state.idleTimer.unref?.();
}

function nextBodyResult(state: BodyState): Promise<BodyResult> {
  if (state.queue.length > 0) {
    const chunk = state.queue.shift() as Buffer;
    state.credit = Math.min(STREAM_WINDOW_CHUNKS, state.credit + 1);
    if (state.options.channel.isAlive()) {
      state.options.channel.send({
        type: 'outbound-stream-window',
        sessionId: state.options.sessionId,
        credit: 1,
      });
    }
    return Promise.resolve({ kind: 'chunk', chunk });
  }
  if (state.errored) return Promise.resolve({ kind: 'error', error: bodyError('invalid_params') });
  if (state.stopped) return Promise.resolve({ kind: 'done' });
  if (state.ended) return Promise.resolve({ kind: 'done' });
  return new Promise((resolve) => state.waiters.push(resolve));
}

function pullBody(state: BodyState, controller: ReadableStreamDefaultController<Uint8Array>): void {
  void nextBodyResult(state).then((result) => {
    if (result.kind === 'chunk') {
      try {
        controller.enqueue(result.chunk);
      } catch {
        /* 流已取消 */
      }
    } else if (result.kind === 'done') {
      try {
        controller.close();
      } catch {
        /* 流已关闭 */
      }
    } else {
      try {
        controller.error(result.error);
      } catch {
        /* 流已出错 */
      }
    }
  });
}

function acceptBodyChunk(state: BodyState, frame: Record<string, unknown>): void {
  if (state.ended || state.errored || state.stopped) return;
  if (frame.seq !== state.expectedSeq || state.credit <= 0) {
    failBody(state, 'invalid_params');
    return;
  }
  const buffer = decodeStreamChunk(frame.data);
  if (!buffer) {
    failBody(state, 'invalid_params');
    return;
  }
  state.expectedSeq += 1;
  state.credit -= 1;
  state.bytes += buffer.length;
  if (state.bytes > state.options.timings.maxRequestBodyBytes) {
    failBody(state, 'invalid_params');
    return;
  }
  armBodyIdle(state);
  if (state.waiters.length > 0) {
    const waiter = state.waiters.shift() as (result: BodyResult) => void;
    state.credit = Math.min(STREAM_WINDOW_CHUNKS, state.credit + 1);
    if (state.options.channel.isAlive()) {
      state.options.channel.send({
        type: 'outbound-stream-window',
        sessionId: state.options.sessionId,
        credit: 1,
      });
    }
    waiter({ kind: 'chunk', chunk: buffer });
    return;
  }
  state.queue.push(buffer);
}

export function createOutboundRequestBody(
  options: OutboundRequestBodyOptions,
): OutboundRequestBody {
  const state: BodyState = {
    options,
    queue: [],
    waiters: [],
    expectedSeq: 0,
    credit: STREAM_WINDOW_CHUNKS,
    bytes: 0,
    ended: false,
    errored: false,
    stopped: false,
    controller: null,
    idleTimer: null,
    totalTimer: null,
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      state.controller = controller;
      armBodyIdle(state);
      state.totalTimer = setTimeout(
        () => failBody(state, 'network_denied'),
        options.timings.requestBodyTotalMs,
      );
      state.totalTimer.unref?.();
    },
    pull(controller) {
      pullBody(state, controller);
    },
    cancel() {
      stopBody(state);
    },
  });
  return {
    stream,
    onFrame(frame) {
      const type = String(frame.type || '');
      if (type === 'outbound-stream-body-chunk') {
        acceptBodyChunk(state, frame);
        return true;
      }
      if (type === 'outbound-stream-body-end') {
        state.ended = true;
        clearBodyTimers(state);
        wakeBodyWaiters(state, { kind: 'done' });
        return true;
      }
      if (type === 'outbound-stream-body-error') {
        failBody(state, 'invalid_params');
        return true;
      }
      return false;
    },
    stop() {
      stopBody(state);
    },
    bytes: () => state.bytes,
  };
}

function stopBody(state: BodyState): void {
  if (state.stopped) return;
  state.stopped = true;
  clearBodyTimers(state);
  state.queue.length = 0;
  wakeBodyWaiters(state, { kind: 'done' });
  try {
    state.controller?.close();
  } catch {
    /* 流已关闭/出错 */
  }
  if (state.options.channel.isAlive()) {
    state.options.channel.send({
      type: 'outbound-stream-body-cancel',
      sessionId: state.options.sessionId,
    });
  }
}

export function isStreamSessionId(value: unknown): value is string {
  return typeof value === 'string' && STREAM_ID_PATTERN.test(value);
}
