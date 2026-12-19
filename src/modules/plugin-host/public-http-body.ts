/* 公共路由请求体流式泵：客户端流 → 16 KiB IPC 块，信用窗口 4 块与 idle/总时长/大小上限。 */
import { STREAM_WINDOW_CHUNKS } from './plugin-http-limits.js';
import { encodeStreamChunk, sliceStreamChunks } from './stream-frames.js';

export interface PublicBodyRawRequest {
  resume?(): unknown;
  pause?(): unknown;
  [Symbol.asyncIterator]?(): AsyncIterator<unknown>;
}

export interface BodyPumpTarget {
  rawReq: PublicBodyRawRequest;
  idleMs: number;
  totalMs: number;
  send(frame: Record<string, unknown>): void;
  onBytes(bytes: number): boolean;
  onIdleTimeout(): void;
  onOverLimit(): void;
  onClientAbort(): void;
}

export interface PublicBodyPump {
  start(): void;
  stop(drain: boolean): void;
  addCredit(count: number): void;
}

interface PumpState {
  target: BodyPumpTarget;
  credit: number;
  seq: number;
  stopped: boolean;
  draining: boolean;
  started: boolean;
  waiters: Array<() => void>;
  idleTimer: NodeJS.Timeout | null;
  totalTimer: NodeJS.Timeout | null;
}

function clearPumpTimers(state: PumpState): void {
  if (state.idleTimer) clearTimeout(state.idleTimer);
  if (state.totalTimer) clearTimeout(state.totalTimer);
  state.idleTimer = null;
  state.totalTimer = null;
}

function wakePump(state: PumpState): void {
  for (const waiter of state.waiters.splice(0)) waiter();
}

function stopPump(state: PumpState, drain: boolean): void {
  if (state.stopped) return;
  state.stopped = true;
  state.draining = drain;
  clearPumpTimers(state);
  wakePump(state);
  if (drain) {
    try {
      state.target.rawReq.resume?.();
    } catch {
      /* 已关闭 */
    }
    return;
  }
  try {
    state.target.rawReq.pause?.();
  } catch {
    /* 已关闭 */
  }
}

function resetPumpIdle(state: PumpState): void {
  if (state.idleTimer) clearTimeout(state.idleTimer);
  state.idleTimer = setTimeout(() => {
    if (state.stopped) return;
    stopPump(state, false);
    state.target.onIdleTimeout();
  }, state.target.idleMs);
  state.idleTimer.unref?.();
}

async function waitPumpCredit(state: PumpState): Promise<boolean> {
  while (state.credit <= 0) {
    if (state.stopped) return false;
    await new Promise<void>((resolve) => state.waiters.push(resolve));
  }
  if (state.stopped) return false;
  state.credit -= 1;
  return true;
}

async function sendPumpPieces(state: PumpState, pieces: Buffer[]): Promise<boolean> {
  for (const piece of pieces) {
    if (state.stopped) return false;
    if (!(await waitPumpCredit(state))) return false;
    if (!state.target.onBytes(piece.length)) {
      stopPump(state, false);
      state.target.onOverLimit();
      return false;
    }
    state.target.send({
      type: 'http-stream-body-chunk',
      seq: state.seq,
      data: encodeStreamChunk(piece),
    });
    state.seq += 1;
  }
  return true;
}

function chunkToBuffer(raw: unknown): Buffer {
  if (Buffer.isBuffer(raw)) return raw;
  if (typeof raw === 'string') return Buffer.from(raw);
  return Buffer.from(raw as Uint8Array);
}

async function runBodyPump(state: PumpState): Promise<void> {
  resetPumpIdle(state);
  state.totalTimer = setTimeout(() => {
    if (state.stopped) return;
    stopPump(state, false);
    state.target.onIdleTimeout();
  }, state.target.totalMs);
  state.totalTimer.unref?.();
  try {
    for await (const raw of state.target.rawReq as AsyncIterable<unknown>) {
      if (state.stopped) {
        // drain 模式继续消费并丢弃剩余请求体，避免提前关闭 IncomingMessage 迭代器触发 aborted 误判。
        if (state.draining) continue;
        return;
      }
      resetPumpIdle(state);
      const pieces = sliceStreamChunks(chunkToBuffer(raw));
      if (pieces.length > 0) {
        const sent = await sendPumpPieces(state, pieces);
        if (!sent && !state.draining) return;
      }
    }
    if (!state.stopped) state.target.send({ type: 'http-stream-body-end' });
  } catch {
    if (!state.stopped) {
      stopPump(state, false);
      state.target.onClientAbort();
    }
  } finally {
    clearPumpTimers(state);
  }
}

export function createPublicBodyPump(target: BodyPumpTarget): PublicBodyPump {
  const state: PumpState = {
    target,
    credit: STREAM_WINDOW_CHUNKS,
    seq: 0,
    stopped: false,
    draining: false,
    started: false,
    waiters: [],
    idleTimer: null,
    totalTimer: null,
  };
  return {
    start(): void {
      if (state.started) return;
      state.started = true;
      void runBodyPump(state);
    },
    stop(drain: boolean): void {
      stopPump(state, drain);
    },
    addCredit(count: number): void {
      state.credit = Math.min(
        STREAM_WINDOW_CHUNKS,
        state.credit + Math.max(0, Math.min(count, STREAM_WINDOW_CHUNKS)),
      );
      wakePump(state);
    },
  };
}
