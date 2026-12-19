/* 插件子进程公共 HTTP 流式入口：handleHttp(request, response) 契约与 http-stream-* 帧。 */
import {
  STREAM_CHUNK,
  STREAM_MAX_FRAME_BYTES,
  STREAM_SESSION_PATTERN,
  decodeBase64Chunk,
  fail,
  isValidPublicResponseHeader,
  streamFrameBytes,
  validatePublicResponseHeaders,
} from '../runner-common/runner-entry.js';
import type { Dict, HttpSessionState } from '../runner-common/runner-entry.js';
type HttpHandler = (request: unknown, response: unknown) => unknown;
interface Runtime {
  send(message: Dict): void;
  getModule(): { handleHttp?: HttpHandler } | null;
}
type Session = HttpSessionState;
export interface HttpStreamRuntime {
  onFrame(data: Dict): void;
}

const MAX_SESSIONS = 256;
const sessions = new Map<string, Session>();
let runtime: Runtime | null = null;

function sendFrame(session: Session, type: string, extra: Dict = {}): void {
  runtime?.send({ type, sessionId: session.id, ...extra });
}

function ensureHead(session: Session): void {
  if (session.headSent) return;
  session.headSent = true;
  sendFrame(session, 'http-stream-response-head', {
    status: session.status,
    headers: session.headers,
  });
}

function wakeCredit(session: Session): void {
  const waiters = session.creditWaiters.splice(0);
  for (const waiter of waiters) {
    if (session.closed || session.aborted) waiter.reject(fail('aborted'));
    else waiter.resolve();
  }
}

async function waitCredit(session: Session): Promise<void> {
  while (session.credit <= 0) {
    if (session.closed || session.aborted) throw fail('aborted');
    await new Promise<void>((resolve, reject) => {
      session.creditWaiters.push({ resolve, reject });
    });
  }
  if (session.closed || session.aborted) throw fail('aborted');
  session.credit -= 1;
}

function chunkBuffer(chunk: unknown): Buffer {
  if (typeof chunk === 'string') return Buffer.from(chunk, 'utf8');
  if (chunk instanceof Uint8Array) return Buffer.from(chunk);
  throw fail('invalid_response');
}

function writeChunk(session: Session, chunk: unknown): Promise<void> {
  if (session.responseEnded) return Promise.reject(fail('closed'));
  if (session.closed || session.aborted) return Promise.reject(fail('aborted'));
  const buffer = chunkBuffer(chunk);
  if (buffer.length > STREAM_CHUNK) throw fail('invalid_response');
  const task = session.chain.then(async () => {
    if (session.responseEnded) throw fail('closed');
    if (session.closed || session.aborted) throw fail('aborted');
    if (buffer.length === 0) return;
    ensureHead(session);
    await waitCredit(session);
    if (session.closed || session.aborted) throw fail('aborted');
    const seq = session.nextSeq;
    session.nextSeq += 1;
    sendFrame(session, 'http-stream-response-chunk', {
      seq,
      data: buffer.toString('base64'),
    });
  });
  session.chain = task.catch(() => undefined);
  return task;
}

function finishResponse(session: Session): void {
  if (session.responseEnded) return;
  session.responseEnded = true;
  ensureHead(session);
  sendFrame(session, 'http-stream-response-end');
  sessions.delete(session.id);
  abortSession(session);
}

function endResponse(session: Session, chunk?: unknown): Promise<void> {
  if (session.responseEnded) return Promise.resolve();
  if (session.closed || session.aborted) return Promise.reject(fail('aborted'));
  let buffer: Buffer | null = null;
  if (chunk !== undefined) {
    buffer = chunkBuffer(chunk);
    if (buffer.length > STREAM_CHUNK) throw fail('invalid_response');
  }
  const task = session.chain.then(async () => {
    if (session.responseEnded) return;
    if (session.closed || session.aborted) throw fail('aborted');
    ensureHead(session);
    if (buffer && buffer.length > 0) {
      await waitCredit(session);
      if (session.closed || session.aborted) throw fail('aborted');
      const seq = session.nextSeq;
      session.nextSeq += 1;
      sendFrame(session, 'http-stream-response-chunk', {
        seq,
        data: buffer.toString('base64'),
      });
    }
    finishResponse(session);
  });
  session.chain = task.catch(() => undefined);
  return task;
}

function abortSession(session: Session): void {
  session.aborted = true;
  session.closed = true;
  if (!session.controller.signal.aborted) session.controller.abort();
  const creditWaiters = session.creditWaiters.splice(0);
  for (const waiter of creditWaiters) waiter.reject(fail('aborted'));
  const bodyWaiters = session.bodyWaiters.splice(0);
  for (const waiter of bodyWaiters) waiter.reject(fail('aborted'));
}

function notifyBody(session: Session): void {
  const waiters = session.bodyWaiters.splice(0);
  for (const waiter of waiters) {
    if (session.bodyQueue.length > 0) {
      waiter.resolve({ value: session.bodyQueue.shift() as Uint8Array, done: false });
      sendFrame(session, 'http-stream-body-pull', { count: 1 });
    } else if (session.bodyError) waiter.reject(fail('aborted'));
    else if (session.bodyEnded) waiter.resolve({ value: undefined, done: true });
    else waiter.reject(fail('aborted'));
  }
}

function bodyIterator(session: Session): AsyncIterator<Uint8Array> {
  return {
    next(): Promise<IteratorResult<Uint8Array>> {
      if (session.aborted || session.bodyError) return Promise.reject(fail('aborted'));
      if (session.bodyQueue.length > 0) {
        const value = session.bodyQueue.shift() as Uint8Array;
        sendFrame(session, 'http-stream-body-pull', { count: 1 });
        return Promise.resolve({ value, done: false });
      }
      if (session.bodyEnded) return Promise.resolve({ value: undefined, done: true });
      return new Promise((resolve, reject) => {
        session.bodyWaiters.push({ resolve, reject });
      });
    },
  };
}

function bodyIterable(session: Session): AsyncIterable<Uint8Array> {
  return {
    [Symbol.asyncIterator]() {
      const iterator = bodyIterator(session);
      Object.assign(iterator, {
        return(): Promise<IteratorResult<Uint8Array>> {
          if (!session.bodyEnded && !session.aborted && !session.closed) {
            sendFrame(session, 'http-stream-body-cancel');
          }
          session.bodyEnded = true;
          notifyBody(session);
          return Promise.resolve({ value: undefined, done: true });
        },
      });
      return iterator as AsyncIterator<Uint8Array> & {
        return(): Promise<IteratorResult<Uint8Array>>;
      };
    },
  };
}

function writeBytesAndEnd(session: Session, buffer: Buffer): Promise<void> {
  const task = session.chain.then(async () => {
    if (session.responseEnded) throw fail('closed');
    if (session.closed || session.aborted) throw fail('aborted');
    ensureHead(session);
    for (let offset = 0; offset < buffer.length; offset += STREAM_CHUNK) {
      await waitCredit(session);
      if (session.closed || session.aborted) throw fail('aborted');
      const piece = buffer.subarray(offset, Math.min(buffer.length, offset + STREAM_CHUNK));
      const seq = session.nextSeq;
      session.nextSeq += 1;
      sendFrame(session, 'http-stream-response-chunk', {
        seq,
        data: piece.toString('base64'),
      });
    }
    finishResponse(session);
  });
  session.chain = task.catch(() => undefined);
  return task;
}

function setHeaderOn(session: Session, name: unknown, value: unknown): void {
  if (session.headSent || session.responseEnded) throw fail('invalid_response');
  if (typeof name !== 'string') throw fail('invalid_response');
  const lower = name.toLowerCase();
  if (!isValidPublicResponseHeader(lower, value)) throw fail('invalid_response');
  const next = { ...session.headers, [lower]: value as string };
  if (!validatePublicResponseHeaders(next)) throw fail('invalid_response');
  session.headers = next;
}

function setStatusOn(session: Session, code: unknown): void {
  if (session.headSent || session.responseEnded) throw fail('invalid_response');
  if (typeof code !== 'number' || !Number.isInteger(code) || code < 200 || code > 599) {
    throw fail('invalid_response');
  }
  session.status = code;
}

function jsonResponse(session: Session, status: unknown, body: unknown): Promise<void> {
  setStatusOn(session, status);
  setHeaderOn(session, 'content-type', 'application/json; charset=utf-8');
  let text: string;
  try {
    const encoded = JSON.stringify(body);
    if (typeof encoded !== 'string') throw new Error('unserializable');
    text = encoded;
  } catch {
    throw fail('invalid_response');
  }
  return writeBytesAndEnd(session, Buffer.from(text, 'utf8'));
}

function textResponse(session: Session, status: unknown, body: unknown): Promise<void> {
  if (typeof body !== 'string') throw fail('invalid_response');
  setStatusOn(session, status);
  setHeaderOn(session, 'content-type', 'text/plain; charset=utf-8');
  return writeBytesAndEnd(session, Buffer.from(body, 'utf8'));
}

function makeResponse(session: Session): unknown {
  return Object.freeze({
    status: (code: unknown) => setStatusOn(session, code),
    setHeader: (name: unknown, value: unknown) => setHeaderOn(session, name, value),
    write: (chunk: unknown) => writeChunk(session, chunk),
    end: (chunk?: unknown) => endResponse(session, chunk),
    json: (status: unknown, body: unknown) => jsonResponse(session, status, body),
    text: (status: unknown, body: unknown) => textResponse(session, status, body),
    signal: session.controller.signal,
    get writableEnded() {
      return session.responseEnded;
    },
  });
}

function freezeQuery(raw: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return Object.freeze(out);
  for (const [key, value] of Object.entries(raw as Dict)) {
    out[key] = Array.isArray(value) ? Object.freeze([...value]) : value;
  }
  return Object.freeze(out);
}

function makeRequest(session: Session, data: Dict): unknown {
  const headers = Object.freeze({ ...((data.headers as Dict) || {}) });
  return Object.freeze({
    method: String(data.method || ''),
    path: String(data.path || '/'),
    query: freezeQuery(data.query),
    headers,
    requestId: String(data.requestId || ''),
    body: bodyIterable(session),
    signal: session.controller.signal,
  });
}

function createSession(id: string, data: Dict): Session {
  const session: Session = {
    id,
    controller: new AbortController(),
    status: 200,
    headers: {},
    headSent: false,
    responseEnded: false,
    closed: false,
    aborted: false,
    credit: 4,
    creditWaiters: [],
    chain: Promise.resolve(),
    nextSeq: 0,
    bodySeq: 0,
    bodyQueue: [],
    bodyWaiters: [],
    bodyEnded: data.hasBody !== true,
    bodyError: null,
  };
  return session;
}

function failHandler(session: Session, category: string): void {
  if (session.responseEnded) return;
  sendFrame(session, 'http-stream-response-error', { category });
  sessions.delete(session.id);
  abortSession(session);
}

function handleOpen(data: Dict): void {
  const id = String(data.sessionId || '');
  if (!STREAM_SESSION_PATTERN.test(id) || sessions.has(id) || sessions.size >= MAX_SESSIONS) return;
  const session = createSession(id, data);
  sessions.set(id, session);
  const mod = runtime?.getModule();
  if (!mod || typeof mod.handleHttp !== 'function') {
    sendFrame(session, 'http-stream-response-error', { category: 'invalid_response' });
    sessions.delete(id);
    abortSession(session);
    return;
  }
  const request = makeRequest(session, data);
  const response = makeResponse(session);
  Promise.resolve()
    .then(() => mod.handleHttp?.(request, response))
    .then(
      () => (session.responseEnded || session.closed ? undefined : endResponse(session)),
      (err: unknown) =>
        failHandler(
          session,
          (err as { code?: string } | null)?.code === 'invalid_response'
            ? 'invalid_response'
            : 'plugin_error',
        ),
    )
    .catch(() => failHandler(session, 'plugin_error'));
}

function onBodyChunk(session: Session, data: Dict): void {
  if (session.bodyEnded || session.aborted || session.closed) return;
  if (data.seq !== session.bodySeq) {
    failHandler(session, 'invalid_response');
    return;
  }
  const buffer = decodeBase64Chunk(data.data);
  if (!buffer) {
    failHandler(session, 'invalid_response');
    return;
  }
  session.bodySeq += 1;
  session.bodyQueue.push(buffer);
  notifyBody(session);
}

export function createHttpStreamRuntime(rt: Runtime): HttpStreamRuntime {
  runtime = rt;
  return {
    onFrame(data: Dict): void {
      if (streamFrameBytes(data) > STREAM_MAX_FRAME_BYTES) {
        const oversized = sessions.get(String(data.sessionId || ''));
        if (oversized) failHandler(oversized, 'invalid_response');
        return;
      }
      const type = String(data.type || '');
      if (type === 'http-stream-open') {
        handleOpen(data);
        return;
      }
      const session = sessions.get(String(data.sessionId || ''));
      if (!session) return;
      if (type === 'http-stream-body-chunk') onBodyChunk(session, data);
      else if (type === 'http-stream-body-end') {
        session.bodyEnded = true;
        notifyBody(session);
      } else if (type === 'http-stream-body-error') {
        session.bodyError = 'aborted';
        session.bodyEnded = true;
        notifyBody(session);
      } else if (type === 'http-stream-window') {
        const credit = Number(data.credit);
        if (Number.isInteger(credit) && credit > 0) session.credit += Math.min(credit, 8);
        wakeCredit(session);
      } else if (type === 'http-stream-cancel') {
        sessions.delete(session.id);
        abortSession(session);
      }
    },
  };
}
