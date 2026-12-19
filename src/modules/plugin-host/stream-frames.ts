/* 插件宿主流式 IPC 帧协议常量、会话通道接口与严格 base64 块编解码。 */
import { randomBytes } from 'node:crypto';
import { STREAM_CHUNK_BYTES, STREAM_MAX_FRAME_BYTES } from './plugin-http-limits.js';

export type StreamCancelReason =
  'client_aborted' | 'timeout' | 'plugin_stop' | 'plugin_unavailable' | 'host_shutdown';

/** 取消原因 → 审计 errorCategory（保持固定类别，区分客户端/超时/停用/崩溃/宿主关闭）。 */
export function abortCategoryFor(reason: string): string {
  if (reason === 'client_aborted') return 'client_aborted';
  if (reason === 'timeout') return 'plugin_timeout';
  if (reason === 'plugin_stop') return 'plugin_stop';
  if (reason === 'plugin_unavailable') return 'plugin_unavailable';
  return 'plugin_unavailable';
}

export interface StreamFrameHandler {
  kind: 'http' | 'outbound';
  onFrame(frame: Record<string, unknown>): void;
  onAbort(reason: StreamCancelReason): void;
  onProtocolError?(detail: string): void;
}

export interface StreamChannel {
  register(streamId: string, handler: StreamFrameHandler): boolean;
  unregister(streamId: string): void;
  send(frame: Record<string, unknown>): boolean;
  isAlive(): boolean;
}

export const STREAM_ID_PATTERN = /^[0-9a-f]{32}$/;
export const HTTP_STREAM_PREFIX = 'http-stream-';
export const OUTBOUND_STREAM_PREFIX = 'outbound-stream-';
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

export function newStreamId(): string {
  return randomBytes(16).toString('hex');
}

export function encodeStreamChunk(chunk: Uint8Array): string {
  return Buffer.from(chunk).toString('base64');
}

/** 严格解码一块 base64（规范编码、1..16 KiB 原始字节）；非法返回 null。 */
export function decodeStreamChunk(raw: unknown): Buffer | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length % 4 !== 0) return null;
  if (!BASE64_PATTERN.test(raw)) return null;
  const buffer = Buffer.from(raw, 'base64');
  if (buffer.length === 0 || buffer.length > STREAM_CHUNK_BYTES) return null;
  if (buffer.toString('base64') !== raw) return null;
  return buffer;
}

export function streamFrameBytes(frame: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(frame), 'utf8');
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

export function isStreamFrameType(type: string): boolean {
  return type.startsWith(HTTP_STREAM_PREFIX) || type.startsWith(OUTBOUND_STREAM_PREFIX);
}

export function isStreamFrameWithinLimit(frame: unknown): boolean {
  return streamFrameBytes(frame) <= STREAM_MAX_FRAME_BYTES;
}

/** 按 ≤16 KiB 切片（返回非空 slices；空输入返回 []）。 */
export function sliceStreamChunks(buffer: Uint8Array): Buffer[] {
  const source = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const out: Buffer[] = [];
  for (let offset = 0; offset < source.length; offset += STREAM_CHUNK_BYTES) {
    out.push(source.subarray(offset, Math.min(source.length, offset + STREAM_CHUNK_BYTES)));
  }
  return out;
}

export function isValidStreamId(value: unknown): value is string {
  return typeof value === 'string' && STREAM_ID_PATTERN.test(value);
}
