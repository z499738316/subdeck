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

/**
 * 给 SSE 响应流套任意连续无新数据的 idle 超时：每收到一块数据重置计时，
 * 到期取消底层 reader 并以 StreamIdleError 结束消费端。
 */
function withStreamIdle(stream: ReadableStream<Uint8Array>, idleMs: unknown) {
  const limit = Number(idleMs);
  if (!Number.isFinite(limit) || limit <= 0) return stream;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let settled = false;
  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const fail = (controller: ReadableStreamDefaultController<Uint8Array>, error: Error) => {
    if (settled) return;
    settled = true;
    clear();
    void reader?.cancel().catch(() => {});
    controller.error(error);
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      reader = stream.getReader();
      const pump = () => {
        if (settled || !reader) return;
        clear();
        timer = setTimeout(() => {
          const error = new Error('上游流式响应空闲超时');
          error.name = 'StreamIdleError';
          fail(controller, error);
        }, Math.floor(limit));
        if (typeof timer.unref === 'function') timer.unref();
        reader.read().then(
          ({ done, value }) => {
            if (settled) return;
            clear();
            if (done) {
              settled = true;
              controller.close();
              return;
            }
            controller.enqueue(value);
            pump();
          },
          (err) => fail(controller, err instanceof Error ? err : new Error('流读取失败')),
        );
      };
      pump();
    },
    cancel() {
      settled = true;
      clear();
      return reader?.cancel() ?? Promise.resolve();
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

function parseSseFrame(block: string): { event: string; data: string } {
  let event = '';
  const data: string[] = [];
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
  }
  return { event, data: data.join('\n') };
}

/**
 * SSE 规范允许 CR、LF、CRLF 三种行终止符。末尾单独的 CR 可能是跨 chunk
 * 的 CRLF 前半段，先保留到下一个 chunk，避免把一次换行误拆成两次空行；
 * 若它前面已经是 CR/LF，则无论后面是否接 LF 都构成空行边界，可以直接归一化。
 */
function normalizeSseNewlines(buffer: string): string {
  const prev = buffer[buffer.length - 2];
  const holdCr = buffer.endsWith('\r') && prev !== '\r' && prev !== '\n';
  const body = holdCr ? buffer.slice(0, -1) : buffer;
  const normalized = body.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  return holdCr ? `${normalized}\r` : normalized;
}

function doneFrame(event: string, data: string, withEvent: boolean): boolean {
  const errorEvent = withEvent && event.trim().toLowerCase() === 'error';
  return data.trim() === '[DONE]' && !errorEvent;
}

/**
 * 解析 OpenAI 风格的 SSE 流。
 * 默认逐条返回 data 字符串；withEvent=true 时返回 { event, data }，
 * 供调用方识别 `event: error` 这类只靠 data 无法判断的错误帧。
 * 同时兼容 Anthropic 上游（网关直接透传时会走另一条路径）。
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
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > maxEventBytes) throw new Error('SSE 事件过大');
      buffer = normalizeSseNewlines(buffer);
      let index = buffer.indexOf('\n\n');
      while (index >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const { event, data } = parseSseFrame(block);
        // 空 data 的 `event: error` 也要让调用方看到，否则会被当成正常结束。
        if (data || (withEvent && event)) {
          // `event: error` + `data: [DONE]` 是矛盾形状：错误帧不能因为
          // data 恰好是结束标记就被当成正常结束。
          // `[DONE]` 是合法的流结束标记；调用方据此区分“正常空流”和
          // “整条流没有任何事件行”的异常响应（如误标为 SSE 的 JSON 错误体）。
          if (doneFrame(event, data, withEvent)) {
            if (typeof onDone === 'function') onDone();
            return;
          }
          yield withEvent ? { event, data } : data;
        }
        index = buffer.indexOf('\n\n');
      }
    }
    buffer += decoder.decode();
    buffer = buffer.replace(/\r\n?/g, '\n').trim();
    if (buffer) {
      const { event, data } = parseSseFrame(buffer);
      // 与流内分支保持一致：最后一个事件块缺少结尾空行时，非 error 事件下的
      // `data: [DONE]` 仍然是结束标记，不能当成普通帧交给调用方误判为错误。
      if (doneFrame(event, data, withEvent)) {
        if (typeof onDone === 'function') onDone();
        return;
      }
      if (data || (withEvent && event)) {
        yield withEvent ? { event, data } : data;
      }
    }
  } finally {
    if (typeof reader.releaseLock === 'function') reader.releaseLock();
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
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > maxEventBytes) throw new Error('SSE 事件过大');
      buffer = normalizeSseNewlines(buffer);
      let index = buffer.indexOf('\n\n');
      while (index >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (block.trim()) yield block;
        index = buffer.indexOf('\n\n');
      }
    }
    buffer += decoder.decode();
    buffer = buffer.replace(/\r\n?/g, '\n');
    if (buffer.trim()) yield buffer;
  } finally {
    if (typeof reader.releaseLock === 'function') reader.releaseLock();
  }
}
