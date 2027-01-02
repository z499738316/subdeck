/* 管理 API 客户端请求体：读取器/取消守卫、超时与错误映射内部实现。 */
import { ApiError } from '../errors';

export const DEFAULT_TIMEOUT_MS = 30_000;

export interface SendOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
function requestTimeoutError(): ApiError {
  return new ApiError({ message: '请求超时，请稍后重试', status: 408, code: 'timeout' });
}

export function requestAbortedError(): ApiError {
  return new ApiError({ message: '请求已取消', status: 0, code: 'aborted' });
}
function requestNetworkError(): ApiError {
  return new ApiError({
    message: '网络连接失败，请检查服务是否正常运行',
    status: 0,
    code: 'network_error',
  });
}

function isAbortError(error: unknown): boolean {
  return isRecord(error) && error.name === 'AbortError';
}

function isAbortFailure(error: unknown): boolean {
  return error instanceof ApiError && (error.code === 'timeout' || error.code === 'aborted');
}

interface StreamReaderLike {
  read(): Promise<{ done: boolean; value?: unknown }>;
  cancel(reason?: unknown): Promise<void> | void;
  releaseLock?: () => void;
}

interface ReadableStreamLike {
  getReader(): StreamReaderLike;
}

interface ResponseBodyLike {
  locked?: boolean;
  cancel?: (reason?: unknown) => Promise<void> | void;
}

function responseStream(response: Response): ReadableStreamLike | null {
  try {
    const body = response.body as unknown;
    if (isRecord(body) && typeof (body as { getReader?: unknown }).getReader === 'function') {
      return body as unknown as ReadableStreamLike;
    }
  } catch {
    /* 自定义响应或已释放的 body 读取失败时退回原生方法 */
  }
  return null;
}

function cancelResponseBody(response: Response): void {
  try {
    const body = response.body as unknown as ResponseBodyLike | null;
    if (!body || body.locked || typeof body.cancel !== 'function') return;
    void Promise.resolve(body.cancel()).catch(() => {});
  } catch {
    /* 取消释放失败不影响错误映射 */
  }
}

function usesNativeMethod(response: Response, method: 'json' | 'text' | 'blob'): boolean {
  try {
    return response[method] === Response.prototype[method];
  } catch {
    return false;
  }
}

function toBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

/** 单次请求的中止守卫：取消读取器、竞争 body 读取与超时/外部取消。 */
export interface BodyAbortGuard {
  /** 注册取消回调（读取器/响应体 cancel）；返回注销函数。 */
  addCancel(handler: () => void): () => void;
  /** 竞争异步操作与中止；超时/外部取消时以 ApiError 拒绝。 */
  race<T>(promise: Promise<T>): Promise<T>;
}

const ABORT_SENTINEL = Symbol('request-aborted');

async function readStreamText(stream: ReadableStreamLike, guard: BodyAbortGuard): Promise<string> {
  const reader = stream.getReader();
  const releaseCancel = guard.addCancel(() => {
    void Promise.resolve(reader.cancel()).catch(() => {});
  });
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (true) {
      const { done, value } = await guard.race(reader.read());
      if (done) break;
      const bytes = toBytes(value);
      if (bytes) text += decoder.decode(bytes, { stream: true });
      else if (typeof value === 'string') text += value;
    }
    text += decoder.decode();
    return text;
  } finally {
    releaseCancel();
    try {
      reader.releaseLock?.();
    } catch {
      /* 读取器已释放或仍有挂起读取时忽略 */
    }
  }
}

async function readStreamBlob(
  response: Response,
  stream: ReadableStreamLike,
  guard: BodyAbortGuard,
): Promise<Blob> {
  const reader = stream.getReader();
  const releaseCancel = guard.addCancel(() => {
    void Promise.resolve(reader.cancel()).catch(() => {});
  });
  const parts: BlobPart[] = [];
  try {
    while (true) {
      const { done, value } = await guard.race(reader.read());
      if (done) break;
      const bytes = toBytes(value);
      if (bytes) parts.push(new Uint8Array(bytes).buffer);
      else if (typeof value === 'string') parts.push(value);
    }
    const type = response.headers.get('content-type') || '';
    return type ? new Blob(parts, { type }) : new Blob(parts);
  } finally {
    releaseCancel();
    try {
      reader.releaseLock?.();
    } catch {
      /* 读取器已释放或仍有挂起读取时忽略 */
    }
  }
}

async function readResponseText(response: Response, guard: BodyAbortGuard): Promise<string> {
  const stream = responseStream(response);
  if (stream && usesNativeMethod(response, 'text')) {
    try {
      return await readStreamText(stream, guard);
    } catch (error) {
      if (isAbortFailure(error)) throw error;
      return '';
    }
  }
  const releaseCancel = guard.addCancel(() => cancelResponseBody(response));
  try {
    return await guard.race(response.text());
  } catch (error) {
    if (isAbortFailure(error)) throw error;
    return '';
  } finally {
    releaseCancel();
  }
}

async function readResponseJson(response: Response, guard: BodyAbortGuard): Promise<unknown> {
  const stream = responseStream(response);
  if (stream && usesNativeMethod(response, 'json')) {
    try {
      const text = await readStreamText(stream, guard);
      try {
        return JSON.parse(text) as unknown;
      } catch {
        return null;
      }
    } catch (error) {
      if (isAbortFailure(error)) throw error;
      return null;
    }
  }
  const releaseCancel = guard.addCancel(() => cancelResponseBody(response));
  try {
    return await guard.race(response.json());
  } catch (error) {
    if (isAbortFailure(error)) throw error;
    return null;
  } finally {
    releaseCancel();
  }
}

export async function readResponseBlob(response: Response, guard: BodyAbortGuard): Promise<Blob> {
  const stream = responseStream(response);
  if (stream && usesNativeMethod(response, 'blob')) {
    return readStreamBlob(response, stream, guard);
  }
  const releaseCancel = guard.addCancel(() => cancelResponseBody(response));
  try {
    return await guard.race(response.blob());
  } finally {
    releaseCancel();
  }
}

export async function readBody(response: Response, guard: BodyAbortGuard): Promise<unknown> {
  if (response.status === 204 || response.status === 205) return undefined;
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    return readResponseText(response, guard);
  }
  return readResponseJson(response, guard);
}

function normalizeRequestFailure(
  error: unknown,
  flags: { timedOut: boolean; externalAborted: boolean; abortSignaled: boolean },
): unknown {
  if (error instanceof ApiError) return error;
  if (flags.timedOut) return requestTimeoutError();
  if (flags.externalAborted || flags.abortSignaled || isAbortError(error)) {
    return requestAbortedError();
  }
  return requestNetworkError();
}

interface AbortControl {
  timedOut: boolean;
  externalAborted: boolean;
  abortSignaled: boolean;
  cancelHandlers: Set<() => void>;
  abortPromise: Promise<never>;
  abortErrorNow: () => ApiError;
  signalAborted: () => void;
  controller: AbortController;
}

function runCancelHandlers(cancelHandlers: Set<() => void>): void {
  for (const handler of [...cancelHandlers]) {
    try {
      handler();
    } catch {
      /* 取消回调失败不阻断错误映射 */
    }
  }
}

function createAbortControl(): AbortControl {
  const controller = new AbortController();
  const cancelHandlers = new Set<() => void>();
  let rejectAbort: ((reason: unknown) => void) | null = null;
  const abortPromise = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  void abortPromise.catch(() => {});
  const control: AbortControl = {
    timedOut: false,
    externalAborted: false,
    abortSignaled: false,
    cancelHandlers,
    abortPromise,
    abortErrorNow: () => (control.timedOut ? requestTimeoutError() : requestAbortedError()),
    signalAborted: () => {
      if (control.abortSignaled) return;
      control.abortSignaled = true;
      controller.abort();
      if (rejectAbort) {
        const reject = rejectAbort;
        rejectAbort = null;
        reject(ABORT_SENTINEL);
      }
      runCancelHandlers(control.cancelHandlers);
    },
    controller,
  };
  return control;
}

function buildAbortGuard(control: AbortControl): BodyAbortGuard {
  const { abortPromise, abortErrorNow } = control;
  return {
    addCancel(handler) {
      if (control.abortSignaled) {
        try {
          handler();
        } catch {
          /* 取消回调失败不阻断错误映射 */
        }
        return () => {};
      }
      control.cancelHandlers.add(handler);
      return () => control.cancelHandlers.delete(handler);
    },
    race<T>(promise: Promise<T>): Promise<T> {
      if (control.abortSignaled) {
        void promise.catch(() => {});
        return Promise.reject<T>(abortErrorNow());
      }
      return Promise.race([promise, abortPromise]).then(
        (value) => {
          // 取消回调可能让挂起的读取先以 done 结束；中止已触发时仍按超时/取消拒绝。
          if (control.abortSignaled) throw abortErrorNow();
          return value;
        },
        (error: unknown) => {
          if (error === ABORT_SENTINEL) throw abortErrorNow();
          if (control.timedOut) throw requestTimeoutError();
          if (control.abortSignaled || control.externalAborted || isAbortError(error)) {
            throw requestAbortedError();
          }
          throw error;
        },
      );
    },
  };
}

interface AbortState {
  controller: AbortController;
  guard: BodyAbortGuard;
  cleanup: () => void;
  failureFlags: () => { timedOut: boolean; externalAborted: boolean; abortSignaled: boolean };
}

function createAbortState(externalSignal: AbortSignal | undefined, timeoutMs: number): AbortState {
  const control = createAbortControl();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onExternalAbort = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!control.timedOut) control.externalAborted = true;
    control.signalAborted();
  };
  if (externalSignal) externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      control.timedOut = true;
      control.signalAborted();
    }, timeoutMs);
  }
  const cleanup = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    control.cancelHandlers.clear();
  };
  return {
    controller: control.controller,
    guard: buildAbortGuard(control),
    cleanup,
    failureFlags: () => ({
      timedOut: control.timedOut,
      externalAborted: control.externalAborted,
      abortSignaled: control.abortSignaled,
    }),
  };
}

export async function send<T>(
  url: string,
  init: RequestInit,
  options: SendOptions,
  consume: (response: Response, guard: BodyAbortGuard) => Promise<T>,
): Promise<T> {
  if (options.signal?.aborted) throw requestAbortedError();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const { controller, guard, cleanup, failureFlags } = createAbortState(options.signal, timeoutMs);
  try {
    let response: Response;
    try {
      response = await guard.race(fetch(url, { ...init, signal: controller.signal }));
    } catch (error) {
      throw normalizeRequestFailure(error, failureFlags());
    }
    try {
      return await consume(response, guard);
    } catch (error) {
      throw normalizeRequestFailure(error, failureFlags());
    }
  } finally {
    cleanup();
  }
}
