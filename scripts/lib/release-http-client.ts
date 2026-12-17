// 发布版本一致性校验的只读 HTTP 客户端：仅 GET + redirect:'manual'，超时中止，
// 响应体流式读取并按字节上限截断（不先全量读入），错误分类不回显响应体。
import { assertPublicResolution, QueryError } from './release-outbound-guard.ts';
import type { LookupLike } from './release-outbound-guard.ts';

export class HttpStatusError extends QueryError {
  readonly status: number;

  constructor(status: number, kind: 'missing' | 'unavailable', message: string) {
    super(kind, message);
    this.status = status;
  }
}

export interface HttpResponseLike {
  status: number;
  headers: { get(name: string): string | null };
  body?: unknown;
  text(): Promise<string>;
}

export interface FetchInitLike {
  method: string;
  headers: Record<string, string>;
  redirect: 'manual';
  signal: AbortSignal;
}

export type FetchLike = (url: string, init: FetchInitLike) => Promise<HttpResponseLike>;

export const defaultFetch: FetchLike = (url, init) =>
  fetch(url, init as RequestInit) as Promise<HttpResponseLike>;

function responseTooLarge(response: HttpResponseLike, maxBytes: number): boolean {
  const header = response.headers?.get?.('content-length');
  if (!header) return false;
  const length = Number(header);
  return Number.isFinite(length) && length > maxBytes;
}

function isReadableStream(value: unknown): value is ReadableStream<Uint8Array> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ReadableStream<Uint8Array>).getReader === 'function'
  );
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function'
  );
}

function cancelBody(response: HttpResponseLike): void {
  if (isReadableStream(response.body)) {
    try {
      void response.body.cancel().catch(() => {});
    } catch {
      /* 取消响应体失败不影响错误分类 */
    }
  }
}

async function readStreamBody(body: ReadableStream<Uint8Array>, maxBytes: number): Promise<string> {
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  let finished = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      if (!value) continue;
      const chunk = Buffer.from(value);
      total += chunk.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          /* 取消失败仍按超限失败 */
        }
        finished = true;
        throw new QueryError('unavailable', '响应体超过大小上限');
      }
      chunks.push(chunk);
    }
  } catch (error) {
    if (!finished) {
      try {
        await reader.cancel();
      } catch {
        /* 取消失败忽略 */
      }
    }
    if (error instanceof QueryError) throw error;
    throw new QueryError('unavailable', '请求超时或网络不可用');
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* 已释放 */
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readAsyncBody(body: AsyncIterable<unknown>, maxBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const value of body) {
      const chunk =
        typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value as Uint8Array);
      total += chunk.byteLength;
      if (total > maxBytes) throw new QueryError('unavailable', '响应体超过大小上限');
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof QueryError) throw error;
    throw new QueryError('unavailable', '请求超时或网络不可用');
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function readResponseTextLimited(
  response: HttpResponseLike,
  maxBytes: number,
): Promise<string> {
  if (responseTooLarge(response, maxBytes)) {
    cancelBody(response);
    throw new QueryError('unavailable', '响应体超过大小上限');
  }
  const body = response.body;
  if (isReadableStream(body)) return readStreamBody(body, maxBytes);
  if (isAsyncIterable(body)) return readAsyncBody(body, maxBytes);
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new QueryError('unavailable', '响应体超过大小上限');
  }
  return text;
}

function assertResponseStatus(response: HttpResponseLike): void {
  if (response.status >= 300 && response.status < 400) {
    cancelBody(response);
    throw new HttpStatusError(response.status, 'unavailable', '重定向被拒绝');
  }
  if (response.status === 404) {
    cancelBody(response);
    throw new HttpStatusError(404, 'missing', '远端资源不存在（404）');
  }
  if (response.status === 429) {
    cancelBody(response);
    throw new HttpStatusError(429, 'unavailable', '请求被限流（429）');
  }
  if (response.status === 403) {
    cancelBody(response);
    throw new HttpStatusError(403, 'unavailable', '访问被拒绝（403）');
  }
  if (response.status < 200 || response.status >= 300) {
    cancelBody(response);
    throw new HttpStatusError(response.status, 'unavailable', `远端返回 HTTP ${response.status}`);
  }
}

async function fetchJsonOnce(
  url: string,
  fetchImpl: FetchLike,
  maxBytes: number,
  lookupImpl: LookupLike,
  signal: AbortSignal,
): Promise<unknown> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') {
    throw new QueryError('unavailable', '仅允许公开 https:// 地址');
  }
  await assertPublicResolution(parsed.hostname, lookupImpl);
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: { accept: 'application/json', 'user-agent': 'subdeck-release-consistency' },
    redirect: 'manual',
    signal,
  });
  assertResponseStatus(response);
  const text = await readResponseTextLimited(response, maxBytes);
  try {
    return JSON.parse(text);
  } catch {
    throw new QueryError('unavailable', '响应不是合法 JSON');
  }
}

export async function fetchJson(
  url: string,
  fetchImpl: FetchLike,
  timeoutMs: number,
  maxBytes: number,
  lookupImpl: LookupLike,
): Promise<unknown> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new QueryError('unavailable', '请求超时或网络不可用'));
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      fetchJsonOnce(url, fetchImpl, maxBytes, lookupImpl, controller.signal),
      timeout,
    ]);
  } catch (error) {
    if (error instanceof QueryError) throw error;
    throw new QueryError('unavailable', '请求超时或网络不可用');
  } finally {
    if (timer) clearTimeout(timer);
  }
}
