import { createParser } from 'eventsource-parser';
import type { AiDynamicValue, AiSseEvent } from '../../../types/ai.js';

interface ReadSseEventsOptions {
  withEvent?: boolean;
  onDone?: () => void;
  maxEventBytes?: number;
  idleMs?: unknown;
}

interface ReadSseRawBlocksOptions {
  maxEventBytes?: number;
  idleMs?: unknown;
}

/** 单个 SSE 块的库解析结果（event/id 未出现时为 undefined；data 已为原始行拼接）。 */
export interface SseBlockParseResult {
  event?: string | undefined;
  id?: string | undefined;
  data: string;
}

/**
 * 用 eventsource-parser 解析单个 SSE 块，不保留手写字段解析。
 * - injectEmptyData=true：追加空 data 行强制派发，覆盖 event-only 帧；返回前去掉注入行带来的尾随换行。
 * - 同一解析器可复用；每次调用重置状态并忽略未知字段/retry 错误（不记录、不回显）。
 */
export function createSseBlockParser(options: { injectEmptyData?: boolean } = {}) {
  const inject = options.injectEmptyData === true;
  let event: string | undefined;
  let id: string | undefined;
  let data = '';
  let pendingId: string | undefined;
  let captured = false;
  const parser = createParser({
    onEvent(message) {
      if (captured) return;
      captured = true;
      event = message.event;
      id = message.id ?? pendingId;
      const value = message.data;
      data = inject && value.endsWith('\n') ? value.slice(0, -1) : value;
    },
    onId(value) {
      pendingId = value;
    },
    onError() {
      /* 未知字段/invalid retry 按旧行为忽略；不得记录或回显上游内容 */
    },
  });
  return (block: string): SseBlockParseResult | null => {
    event = undefined;
    id = undefined;
    data = '';
    pendingId = undefined;
    captured = false;
    parser.reset();
    const normalized = block.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
    parser.feed(inject ? `${normalized}\ndata: \n\n` : `${normalized}\n\n`);
    if (!captured) return null;
    return { event, id, data };
  };
}

function releaseReaderLock(reader: ReadableStreamDefaultReader<Uint8Array>): void {
  try {
    reader.releaseLock?.();
  } catch {
    /* ignore */
  }
}

function cancelReaderAndRelease(
  reader: ReadableStreamDefaultReader<Uint8Array> | null,
): Promise<void> {
  if (!reader) return Promise.resolve();
  let cancelled: unknown;
  try {
    cancelled = reader.cancel();
  } catch {
    cancelled = undefined;
  }
  return Promise.resolve(cancelled)
    .catch(() => undefined)
    .then(() => releaseReaderLock(reader));
}

function finishSseReader(reader: ReadableStreamDefaultReader<Uint8Array>, finished: boolean): void {
  if (!finished && typeof reader.cancel === 'function') {
    try {
      void Promise.resolve(reader.cancel()).catch(() => {});
    } catch {
      /* ignore */
    }
  }
  try {
    reader.releaseLock?.();
  } catch {
    /* ignore */
  }
}

type IdleState = {
  reader: ReadableStreamDefaultReader<Uint8Array> | null;
  timer: ReturnType<typeof setTimeout> | null;
  settled: boolean;
};

function clearIdleTimer(state: IdleState): void {
  if (state.timer) clearTimeout(state.timer);
  state.timer = null;
}

function failIdleStream(
  state: IdleState,
  controller: ReadableStreamDefaultController<Uint8Array>,
  error: Error,
): void {
  if (state.settled) return;
  state.settled = true;
  clearIdleTimer(state);
  const current = state.reader;
  state.reader = null;
  void cancelReaderAndRelease(current);
  controller.error(error);
}

/**
 * 给 SSE 响应流套任意连续无新数据的 idle 超时：每收到一块数据重置计时，
 * 到期取消底层 reader 并以 StreamIdleError 结束消费端。
 */
function withStreamIdle(stream: ReadableStream<Uint8Array>, idleMs: unknown) {
  const limit = Number(idleMs);
  if (!Number.isFinite(limit) || limit <= 0) return stream;
  const state: IdleState = { reader: null, timer: null, settled: false };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      state.reader = stream.getReader();
      const pump = () => {
        const current = state.reader;
        if (state.settled || !current) return;
        clearIdleTimer(state);
        state.timer = setTimeout(() => {
          const error = new Error('上游流式响应空闲超时');
          error.name = 'StreamIdleError';
          failIdleStream(state, controller, error);
        }, Math.floor(limit));
        if (typeof state.timer.unref === 'function') state.timer.unref();
        current.read().then(
          ({ done, value }) => {
            if (state.settled) return;
            clearIdleTimer(state);
            if (done) {
              state.settled = true;
              state.reader = null;
              releaseReaderLock(current);
              controller.close();
              return;
            }
            controller.enqueue(value);
            pump();
          },
          (err) =>
            failIdleStream(state, controller, err instanceof Error ? err : new Error('流读取失败')),
        );
      };
      pump();
    },
    cancel() {
      state.settled = true;
      clearIdleTimer(state);
      const current = state.reader;
      state.reader = null;
      return cancelReaderAndRelease(current);
    },
  });
}

/**
 * 判断上游响应里的 error 字段是否真的表示错误。
 * 部分兼容上游会在正常 chunk / 正常响应里带 error:null/false/0/""/{} 或
 * {code:0}/{code:"0"} 这类占位值，不能据此中断流或改写正常数据。
 */
export function hasMeaningfulUpstreamError(value: AiDynamicValue | undefined): boolean {
  if (typeof value === 'string') return value !== '';
  if (typeof value === 'number') return Number.isFinite(value) && value !== 0;
  // `error:true` 是非标准但含义明确的错误标记；`error:false` 是常见占位。
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.length > 0;
  if (!value || typeof value !== 'object') return false;
  if (typeof value.message === 'string' && value.message.trim() !== '') return true;
  // 个别兼容上游把 message 写成非空对象/数组；这也是错误详情，
  // 不能因为不是字符串就当成占位值而放行。
  if (value.message && typeof value.message === 'object') {
    if (Array.isArray(value.message)) {
      if (value.message.length > 0) return true;
    } else if (Object.keys(value.message).length > 0) {
      return true;
    }
  }
  if (typeof value.type === 'string' && value.type !== '') return true;
  const code = typeof value.code === 'string' ? value.code.trim() : value.code;
  if (typeof code === 'string' && code !== '' && code !== '0') return true;
  if (typeof code === 'number' && code !== 0) return true;
  // 兜底：除 code/message/type 外还有带内容的字段才算真实错误。
  // {code:0, detail:null/0/false} 这类占位对象不能误判，否则正常流会被中断。
  return Object.entries(value).some(([key, item]) => {
    if (key === 'code' || key === 'message' || key === 'type') return false;
    if (item === null || item === undefined || item === '') return false;
    if (Array.isArray(item)) return item.length > 0;
    if (typeof item === 'object') return Object.keys(item).length > 0;
    // 未知字段里的 0/false 同样是空占位；非空字符串、非零数字和 true 才算内容。
    if (typeof item === 'number') return item !== 0;
    if (typeof item === 'boolean') return item;
    return true;
  });
}

export function sseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** 单事件帧解析薄层：仅适配旧语义（event 默认空/trim、event-only 帧保留）。 */
function createSseFrameParser() {
  const parseBlock = createSseBlockParser({ injectEmptyData: true });
  return (block: string): { event: string; data: string } => {
    const parsed = parseBlock(block);
    return { event: (parsed?.event ?? '').trim(), data: parsed?.data ?? '' };
  };
}

/**
 * SSE 规范允许 CR、LF、CRLF 三种行终止符。逐块归一为 LF：CR 立即作为行终止符输出，
 * 若下一块以 LF 开头则吞掉该 LF（跨块的 CRLF 只算一次换行）；CR-only 帧无需等待下一块。
 */
function createSseNewlineNormalizer() {
  let skipLeadingLf = false;
  return (chunk: string): string => {
    if (!chunk) return '';
    let out = '';
    let index = 0;
    if (skipLeadingLf) {
      skipLeadingLf = false;
      if (chunk.charCodeAt(0) === 10) index = 1;
    }
    for (; index < chunk.length; index += 1) {
      const code = chunk.charCodeAt(index);
      if (code === 13) {
        out += '\n';
        if (index === chunk.length - 1) skipLeadingLf = true;
        else if (chunk.charCodeAt(index + 1) === 10) index += 1;
        continue;
      }
      out += chunk[index];
    }
    return out;
  };
}

function doneFrame(event: string, data: string, withEvent: boolean): boolean {
  const errorEvent = withEvent && event.trim().toLowerCase() === 'error';
  return data.trim() === '[DONE]' && !errorEvent;
}

type SseBufferState = { text: string; bytes: number };

function createSseBuffer(): SseBufferState {
  return { text: '', bytes: 0 };
}

function checkSseChunk(state: SseBufferState, raw: string, limit: number): void {
  if (state.bytes + Buffer.byteLength(raw, 'utf8') > limit) throw new Error('SSE 事件过大');
}

function appendSseChunk(state: SseBufferState, chunk: string): void {
  state.text += chunk;
  state.bytes += Buffer.byteLength(chunk, 'utf8');
}

function takeSseBlock(state: SseBufferState, index: number): string {
  const block = state.text.slice(0, index);
  state.text = state.text.slice(index + 2);
  state.bytes -= Buffer.byteLength(block, 'utf8') + 2;
  return block;
}

/**
 * 解析 OpenAI 风格的 SSE 流。
 * 默认逐条返回 data 字符串；withEvent=true 时返回 { event, data }，
 * 供调用方识别 `event: error` 这类只靠 data 无法判断的错误帧。
 * 同时兼容 Anthropic 上游（网关直接透传时会走另一条路径）。
 * 语义要点：空 data 的 event:error 帧保留；event:error + [DONE] 不是正常结束；
 * [DONE] 触发 onDone 并结束；EOF 缺结尾空行时同样 flush 最后一帧。
 */
export async function* readSseEvents(
  stream: ReadableStream<Uint8Array> | null | undefined,
  {
    withEvent = false,
    onDone,
    maxEventBytes = MAX_SSE_EVENT_BYTES,
    idleMs = 0,
  }: ReadSseEventsOptions = {},
): AsyncGenerator<string | AiSseEvent> {
  if (!stream) return;
  const reader = withStreamIdle(stream, idleMs).getReader();
  const decoder = new TextDecoder();
  const parseFrame = createSseFrameParser();
  const normalizeChunk = createSseNewlineNormalizer();
  const sseBuffer = createSseBuffer();
  let finished = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      const decoded = decoder.decode(value, { stream: true });
      checkSseChunk(sseBuffer, decoded, maxEventBytes);
      appendSseChunk(sseBuffer, normalizeChunk(decoded));
      let index = sseBuffer.text.indexOf('\n\n');
      while (index >= 0) {
        const block = takeSseBlock(sseBuffer, index);
        const { event, data } = parseFrame(block);
        if (data || (withEvent && event)) {
          if (doneFrame(event, data, withEvent)) {
            if (typeof onDone === 'function') onDone();
            return;
          }
          yield withEvent ? { event, data } : data;
        }
        index = sseBuffer.text.indexOf('\n\n');
      }
    }
    appendSseChunk(sseBuffer, normalizeChunk(decoder.decode()));
    const buffer = sseBuffer.text.trim();
    if (buffer) {
      const { event, data } = parseFrame(buffer);
      if (doneFrame(event, data, withEvent)) {
        if (typeof onDone === 'function') onDone();
        return;
      }
      if (data || (withEvent && event)) {
        yield withEvent ? { event, data } : data;
      }
    }
  } finally {
    finishSseReader(reader, finished);
  }
}

/**
 * 逐块读取 SSE，返回不包含结尾空行的原始事件块。
 * 用于 Anthropic 透传路径：需要保持原样转发，只对 error 事件按块脱敏。
 */
// 单事件缓冲上限：防御上游逐字节发送永不出现空行的 SSE 事件把内存打满。
export const MAX_SSE_EVENT_BYTES = 8 * 1024 * 1024;

export async function* readSseRawBlocks(
  stream: ReadableStream<Uint8Array> | null | undefined,
  { maxEventBytes = MAX_SSE_EVENT_BYTES, idleMs = 0 }: ReadSseRawBlocksOptions = {},
): AsyncGenerator<string> {
  if (!stream) return;
  const reader = withStreamIdle(stream, idleMs).getReader();
  const decoder = new TextDecoder();
  const normalizeChunk = createSseNewlineNormalizer();
  const sseBuffer = createSseBuffer();
  let finished = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      const decoded = decoder.decode(value, { stream: true });
      checkSseChunk(sseBuffer, decoded, maxEventBytes);
      appendSseChunk(sseBuffer, normalizeChunk(decoded));
      let index = sseBuffer.text.indexOf('\n\n');
      while (index >= 0) {
        const block = takeSseBlock(sseBuffer, index);
        if (block.trim()) yield block;
        index = sseBuffer.text.indexOf('\n\n');
      }
    }
    appendSseChunk(sseBuffer, normalizeChunk(decoder.decode()));
    const buffer = sseBuffer.text;
    if (buffer.trim()) yield buffer;
  } finally {
    finishSseReader(reader, finished);
  }
}
