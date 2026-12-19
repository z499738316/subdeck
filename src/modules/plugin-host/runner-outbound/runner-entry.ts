/* 插件子进程 host.http.stream 客户端：流式请求体/响应体、信用背压、AbortSignal 与取消帧。 */
import {
  DEFAULT_HTTP_STREAM_CALL_WAIT_MS,
  STREAM_MAX_FRAME_BYTES,
  buildStreamWireParams,
  parseHostStreamResult,
  STREAM_SESSION_PATTERN,
  decodeBase64Chunk,
  fail,
  isObject,
  newStreamId,
  splitChunks,
  streamFrameBytes,
  type OutboundStreamState,
} from '../runner-common/runner-entry.js';
import type { Dict } from '../runner-common/runner-entry.js';
interface Runtime {
  send(message: Dict): void;
  callHost(method: string, params: unknown, extra?: Dict, timeoutMs?: number): Promise<unknown>;
}
type StreamState = OutboundStreamState;
export interface OutboundStreamRuntime {
  onFrame(data: Dict): void;
}

const sessions = new Map<string, StreamState>();
let runtime: Runtime | null = null;
let hostStreamCallWaitMs = DEFAULT_HTTP_STREAM_CALL_WAIT_MS;
const MAX_SESSIONS = 128;

export function setHttpStreamCallWaitMs(value: unknown): void {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    hostStreamCallWaitMs = Math.floor(value);
  }
}

function wakeBody(state: StreamState): void {
  const waiters = state.bodyWaiters.splice(0);
  for (const waiter of waiters) waiter();
}

function stopBody(state: StreamState): void {
  state.bodyStopped = true;
  wakeBody(state);
  const stop = state.stopBody;
  state.stopBody = null;
  if (stop) {
    try {
      stop();
    } catch {
      /* 清理迭代器失败忽略 */
    }
  }
}

function failPendingResponses(state: StreamState): void {
  const waiters = state.waiters.splice(0);
  for (const waiter of waiters) {
    if (state.aborted) waiter.resolve({ value: undefined, done: true });
    else waiter.reject(fail('network_denied', '出站响应中断'));
  }
}

function drainResponses(state: StreamState): void {
  while (state.waiters.length > 0) {
    const waiter = state.waiters[0];
    if (state.queue.length > 0) {
      state.waiters.shift();
      const value = state.queue.shift() as Uint8Array;
      if (!state.ended && !state.error && !state.aborted) sendPull(state, 1);
      waiter.resolve({ value, done: false });
    } else if (state.aborted) {
      state.waiters.shift();
      waiter.resolve({ value: undefined, done: true });
    } else if (state.error) {
      state.waiters.shift();
      waiter.reject(fail('network_denied', '出站响应中断'));
    } else if (state.ended) {
      state.waiters.shift();
      waiter.resolve({ value: undefined, done: true });
    } else {
      break;
    }
  }
}

function sendPull(state: StreamState, count: number): void {
  if (state.closed || state.aborted || state.error) return;
  runtime?.send({ type: 'outbound-stream-pull', sessionId: state.id, count });
}

function abortState(state: StreamState, notifyHost: boolean): void {
  if (state.aborted || state.closed) return;
  state.aborted = true;
  state.closed = true;
  if (notifyHost) runtime?.send({ type: 'outbound-stream-abort', sessionId: state.id });
  stopBody(state);
  sessions.delete(state.id);
  failPendingResponses(state);
  state.removeSignal?.();
  state.removeSignal = null;
}

function finishStreamState(state: StreamState): void {
  state.closed = true;
  stopBody(state);
  sessions.delete(state.id);
  state.removeSignal?.();
  state.removeSignal = null;
}

function cleanupState(state: StreamState): void {
  state.closed = true;
  stopBody(state);
  sessions.delete(state.id);
  state.removeSignal?.();
  state.removeSignal = null;
}

function handleFrameCommon(state: StreamState, type: string, data: Dict): boolean {
  if (type === 'outbound-stream-window') {
    const credit = Number(data.credit);
    if (Number.isInteger(credit) && credit > 0) state.bodyCredit += Math.min(credit, 8);
    wakeBody(state);
    return true;
  }
  if (type === 'outbound-stream-body-cancel') {
    state.bodyStopped = true;
    stopBody(state);
    return true;
  }
  if (type === 'outbound-stream-end') {
    state.ended = true;
    finishStreamState(state);
    drainResponses(state);
    return true;
  }
  if (type === 'outbound-stream-error') {
    state.error = true;
    state.queue.length = 0;
    finishStreamState(state);
    drainResponses(state);
    return true;
  }
  return false;
}

function handleFrame(state: StreamState, type: string, data: Dict): void {
  if (state.aborted || handleFrameCommon(state, type, data)) return;
  if (type !== 'outbound-stream-chunk') return;
  if (Number(data.seq) !== state.expectedSeq) {
    state.error = true;
    sessions.delete(state.id);
    drainResponses(state);
    return;
  }
  const buffer = decodeBase64Chunk(data.data);
  if (!buffer) {
    state.error = true;
    sessions.delete(state.id);
    drainResponses(state);
    return;
  }
  state.expectedSeq += 1;
  state.queue.push(buffer);
  drainResponses(state);
}

function makeBodyIterable(state: StreamState): AsyncIterable<Uint8Array> {
  return {
    [Symbol.asyncIterator]() {
      return {
        next(): Promise<IteratorResult<Uint8Array>> {
          if (state.aborted) return Promise.resolve({ value: undefined, done: true });
          if (state.error) return Promise.reject(fail('network_denied', '出站响应中断'));
          if (state.queue.length > 0) {
            const value = state.queue.shift() as Uint8Array;
            if (!state.ended) sendPull(state, 1);
            return Promise.resolve({ value, done: false });
          }
          if (state.ended) return Promise.resolve({ value: undefined, done: true });
          if (!state.pullStarted) {
            state.pullStarted = true;
            sendPull(state, 4);
          }
          return new Promise((resolve, reject) => {
            state.waiters.push({ resolve, reject });
          });
        },
        return(): Promise<IteratorResult<Uint8Array>> {
          abortState(state, true);
          return Promise.resolve({ value: undefined, done: true });
        },
      };
    },
  };
}

function waitBodyCredit(state: StreamState): Promise<void> {
  if (state.bodyCredit > 0) {
    state.bodyCredit -= 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => state.bodyWaiters.push(resolve));
}

function stopReason(state: StreamState): boolean {
  return state.closed || state.aborted || state.hostFailed || state.bodyStopped;
}

async function sendBodyPiece(state: StreamState, piece: Buffer): Promise<boolean> {
  while (state.bodyCredit <= 0) {
    if (stopReason(state)) return false;
    await waitBodyCredit(state);
  }
  if (stopReason(state)) return false;
  state.bodyCredit -= 1;
  const seq = state.nextSeq;
  state.nextSeq += 1;
  runtime?.send({
    type: 'outbound-stream-body-chunk',
    sessionId: state.id,
    seq,
    data: piece.toString('base64'),
  });
  return true;
}

async function pumpIterable(
  state: StreamState,
  iterator: AsyncIterator<unknown>,
): Promise<boolean> {
  for (;;) {
    if (stopReason(state)) return false;
    const next = await iterator.next();
    if (next.done) return true;
    if (!(next.value instanceof Uint8Array)) {
      runtime?.send({
        type: 'outbound-stream-body-error',
        sessionId: state.id,
        category: 'invalid_params',
      });
      return false;
    }
    for (const piece of splitChunks(Buffer.from(next.value))) {
      if (!(await sendBodyPiece(state, piece))) return false;
    }
  }
}

async function runBodyPump(state: StreamState, body: unknown): Promise<void> {
  try {
    if (typeof body === 'string' || body instanceof Uint8Array) {
      const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body);
      for (const piece of splitChunks(bytes)) {
        if (!(await sendBodyPiece(state, piece))) return;
      }
      if (!stopReason(state)) {
        runtime?.send({ type: 'outbound-stream-body-end', sessionId: state.id });
      }
      return;
    }
    if (
      !isObject(body) ||
      typeof (body as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] !== 'function'
    ) {
      runtime?.send({
        type: 'outbound-stream-body-error',
        sessionId: state.id,
        category: 'invalid_params',
      });
      return;
    }
    const iterable = body as unknown as AsyncIterable<unknown>;
    const iterator = iterable[Symbol.asyncIterator]();
    state.stopBody = () => {
      if (typeof iterator.return === 'function') void iterator.return();
    };
    const ok = await pumpIterable(state, iterator);
    if (ok && !stopReason(state)) {
      runtime?.send({ type: 'outbound-stream-body-end', sessionId: state.id });
    }
  } catch {
    if (!stopReason(state)) {
      runtime?.send({
        type: 'outbound-stream-body-error',
        sessionId: state.id,
        category: 'invalid_params',
      });
    }
  }
}

function attachSignal(state: StreamState, signal: unknown): void {
  if (!signal || typeof signal !== 'object') return;
  const candidate = signal as {
    aborted?: boolean;
    addEventListener?: (type: string, listener: () => void, options?: { once?: boolean }) => void;
    removeEventListener?: (type: string, listener: () => void) => void;
  };
  if (typeof candidate?.addEventListener !== 'function') return;
  if (candidate.aborted === true) {
    state.aborted = true;
    state.closed = true;
    return;
  }
  const onAbort = () => abortState(state, true);
  candidate.addEventListener('abort', onAbort, { once: true });
  state.removeSignal = () => candidate.removeEventListener?.('abort', onAbort);
}

function createStreamState(streamId: string): StreamState {
  return {
    id: streamId,
    closed: false,
    aborted: false,
    hostFailed: false,
    ended: false,
    error: false,
    nextSeq: 0,
    expectedSeq: 0,
    queue: [],
    waiters: [],
    pullStarted: false,
    bodyCredit: 4,
    bodyWaiters: [],
    bodyStopped: false,
    stopBody: null,
    removeSignal: null,
  };
}

export async function httpStream(req: unknown): Promise<unknown> {
  if (!runtime) throw fail('internal');
  if (isObject(req) && Object.hasOwn(req, '_streamBody')) throw fail('invalid_params');
  const { params, body, hasBody } = buildStreamWireParams(req);
  const streamId = newStreamId();
  if (!STREAM_SESSION_PATTERN.test(streamId) || sessions.size >= MAX_SESSIONS)
    throw fail('rate_limited');
  const state = createStreamState(streamId);
  if (isObject(req)) attachSignal(state, req.signal);
  if (state.aborted) throw fail('network_denied', '网络访问被拒绝');
  sessions.set(streamId, state);
  const responsePromise = runtime.callHost(
    'http.stream',
    params,
    { streamId },
    hostStreamCallWaitMs,
  );
  if (hasBody) void runBodyPump(state, body);
  let result: unknown;
  try {
    result = await responsePromise;
  } catch (err) {
    state.hostFailed = true;
    cleanupState(state);
    if (state.aborted) throw fail('network_denied', '网络访问被拒绝');
    throw err;
  }
  if (state.aborted) {
    cleanupState(state);
    throw fail('network_denied', '网络访问被拒绝');
  }
  let parsed: { status: number; headers: Record<string, string> };
  try {
    parsed = parseHostStreamResult(result);
  } catch (err) {
    cleanupState(state);
    throw err;
  }
  return {
    status: parsed.status,
    headers: parsed.headers,
    body: makeBodyIterable(state),
    abort: () => abortState(state, true),
  };
}

export function createOutboundStreamRuntime(rt: Runtime): OutboundStreamRuntime {
  runtime = rt;
  return {
    onFrame(data: Dict): void {
      const type = String(data.type || '');
      if (!type.startsWith('outbound-stream-')) return;
      const state = sessions.get(String(data.sessionId || ''));
      if (!state) return;
      if (streamFrameBytes(data) > STREAM_MAX_FRAME_BYTES) {
        abortState(state, true);
        return;
      }
      handleFrame(state, type, data);
    },
  };
}
