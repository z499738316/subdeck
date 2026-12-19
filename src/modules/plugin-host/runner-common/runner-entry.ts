/* 流式 runner 公共辅助：错误码、严格 base64 块编解码、切片、会话 id 与 16 KiB 常量。 */
export type Dict = Record<string, unknown>;
export type StreamError = Error & { code?: string };

export const STREAM_CHUNK = 16 * 1024;
export const STREAM_MAX_FRAME_BYTES = 32 * 1024;
export const DEFAULT_HTTP_STREAM_CALL_WAIT_MS = 65_000;
export const STREAM_SESSION_PATTERN = /^[0-9a-f]{32}$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

export interface HttpSessionState {
  id: string;
  controller: AbortController;
  status: number;
  headers: Record<string, string>;
  headSent: boolean;
  responseEnded: boolean;
  closed: boolean;
  aborted: boolean;
  credit: number;
  creditWaiters: Array<{ resolve: () => void; reject: (error: Error) => void }>;
  chain: Promise<void>;
  nextSeq: number;
  bodySeq: number;
  bodyQueue: Uint8Array[];
  bodyWaiters: Array<{
    resolve: (value: IteratorResult<Uint8Array>) => void;
    reject: (error: Error) => void;
  }>;
  bodyEnded: boolean;
  bodyError: string | null;
}

export interface OutboundStreamState {
  id: string;
  closed: boolean;
  aborted: boolean;
  hostFailed: boolean;
  ended: boolean;
  error: boolean;
  nextSeq: number;
  expectedSeq: number;
  queue: Uint8Array[];
  waiters: Array<{
    resolve: (value: IteratorResult<Uint8Array>) => void;
    reject: (e: Error) => void;
  }>;
  pullStarted: boolean;
  bodyCredit: number;
  bodyWaiters: Array<() => void>;
  bodyStopped: boolean;
  stopBody: (() => void) | null;
  removeSignal: (() => void) | null;
}

export function streamFrameBytes(frame: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(frame), 'utf8');
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

export function fail(code: string, message?: string): StreamError {
  const error = new Error(message || code) as StreamError;
  error.code = code;
  return error;
}

export function isObject(value: unknown): value is Dict {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function newStreamId(): string {
  return globalThis.crypto.randomUUID().replaceAll('-', '');
}

export function decodeBase64Chunk(raw: unknown, maxBytes = STREAM_CHUNK): Buffer | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length % 4 !== 0) return null;
  if (!BASE64_PATTERN.test(raw)) return null;
  const buffer = Buffer.from(raw, 'base64');
  if (buffer.length === 0 || buffer.length > maxBytes) return null;
  return buffer.toString('base64') === raw ? buffer : null;
}

export function encodeBase64Chunk(buffer: Uint8Array): string {
  return Buffer.from(buffer).toString('base64');
}

export function splitChunks(buffer: Uint8Array, maxBytes = STREAM_CHUNK): Buffer[] {
  const source = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const out: Buffer[] = [];
  for (let offset = 0; offset < source.length; offset += maxBytes) {
    out.push(source.subarray(offset, Math.min(source.length, offset + maxBytes)));
  }
  return out;
}

const RESPONSE_HEADERS = new Set([
  'content-type',
  'content-disposition',
  'retry-after',
  'www-authenticate',
  'openai-processing-ms',
]);
const HEADER_LIMITS: Readonly<Record<string, number>> = Object.freeze({
  'content-type': 100,
  'content-disposition': 512,
  'retry-after': 64,
  'www-authenticate': 512,
  'openai-processing-ms': 128,
});
const HEADER_NAME_PATTERN = /^[a-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
const HEADER_BAD_VALUE = /[\u0000-\u0008\u000a-\u001f\u007f]/; // eslint-disable-line no-control-regex -- 拒绝控制字符
const NON_LATIN1 = /[Ā-￿]/;
const CONTENT_TYPE_PATTERN =
  /^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+(?:\s*;\s*charset=utf-8)?$/i;

function headerValueBytes(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

export function isValidPublicResponseHeader(name: string, value: unknown): boolean {
  if (!HEADER_NAME_PATTERN.test(name) || typeof value !== 'string') return false;
  if (HEADER_BAD_VALUE.test(value) || NON_LATIN1.test(value)) return false;
  if (name === 'content-type') {
    return headerValueBytes(value) <= 100 && CONTENT_TYPE_PATTERN.test(value);
  }
  if (RESPONSE_HEADERS.has(name)) return headerValueBytes(value) <= (HEADER_LIMITS[name] || 0);
  return name.startsWith('x-ratelimit-') && headerValueBytes(value) <= 128 && name.length <= 64;
}

export function validatePublicResponseHeaders(headers: Record<string, string>): boolean {
  const names = Object.keys(headers);
  if (names.length > 20) return false;
  let rate = 0;
  for (const name of names) {
    if (!isValidPublicResponseHeader(name, headers[name])) return false;
    if (name.startsWith('x-ratelimit-')) rate += 1;
  }
  return rate <= 8;
}

export function parseHostStreamResult(raw: unknown): {
  status: number;
  headers: Record<string, string>;
} {
  if (!isObject(raw)) throw fail('internal');
  const status = raw.status;
  if (typeof status !== 'number' || !Number.isInteger(status) || status < 100 || status > 599) {
    throw fail('internal');
  }
  const headers: Record<string, string> = {};
  if (isObject(raw.headers)) {
    for (const [key, value] of Object.entries(raw.headers)) {
      if (typeof value === 'string') headers[key.toLowerCase()] = value;
    }
  }
  return { status, headers };
}

export function buildStreamWireParams(req: unknown): {
  params: unknown;
  body?: unknown;
  hasBody: boolean;
} {
  if (!isObject(req)) return { params: req, hasBody: false };
  const params: Dict = {};
  for (const [key, value] of Object.entries(req)) {
    if (key === 'signal' || key === 'body' || key === '_streamBody') continue;
    params[key] = value;
  }
  const hasBody = req.body !== undefined;
  params._streamBody = hasBody;
  return { params, body: req.body, hasBody };
}
