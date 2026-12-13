import { hasMeaningfulUpstreamError, sseEvent } from '../../shared/ai/protocol/index.js';
import {
  hasUpstreamErrorPayload,
  hasPlaceholderErrorWithMessage,
} from './internal/error-payload.js';
import { sanitizeUpstreamError } from './http.js';
import type { AiDynamicValue, AiOpenAiChunk } from '../../types/ai.js';

const STREAM_ERROR_MESSAGE = '上游流式响应返回错误';
const SAFE_ERROR_TYPE = /^[A-Za-z0-9_.-]{1,64}$/;

/** 白名单重建后的错误对象（只保留 type/message/code）。 */
type SafeErrorObject = {
  type: string;
  message: string;
  code?: string;
};

/** 上游错误对象的读取视图；字段仍是 unknown，逐项 typeof 守卫。 */
interface UpstreamErrorView {
  type?: unknown;
  code?: unknown;
  message?: unknown;
}

/** SSE 块形状判定结果：是否包含未知行/不安全 event 行/额外行等。 */
interface SseBlockFlags {
  hasUnknownLine: boolean;
  hasUnsafeEventLine: boolean;
  eventLineNeedsRedaction: boolean;
  hasExtraLine: boolean;
  hasEventLine: boolean;
  errorEvent: boolean;
}

/** OpenAI 兼容 chunk 的读取视图；上游 JSON 不可信，字段保持 unknown。 */
interface OpenAiChunkView {
  error?: AiDynamicValue;
  choices?: unknown;
  message?: unknown;
  type?: unknown;
  object?: unknown;
  [key: string]: unknown;
}

/** 兼容帧读取视图（event 行 + data 行）。 */
interface SseFrameView {
  event?: unknown;
  data?: unknown;
}

function sanitizeErrorText(
  value: unknown,
  secrets: ReadonlyArray<unknown>,
  redactValues: ReadonlyArray<unknown>,
) {
  if (typeof value !== 'string' || !value.trim()) return '';
  return sanitizeUpstreamError(value, secrets, redactValues);
}

/**
 * 用允许列表重建上游错误对象。上游错误里的未识别字段（token、upstream、
 * 任意嵌套对象）不直接转发，避免它们绕过密钥与地址脱敏。
 */
function sanitizeErrorObject(
  error: unknown,
  fallbackMessage: unknown,
  secrets: ReadonlyArray<unknown>,
  redactValues: ReadonlyArray<unknown>,
) {
  let type = 'api_error';
  let code = '';
  let message = '';
  if (typeof error === 'string') {
    message = error;
  } else if (error && typeof error === 'object' && !Array.isArray(error)) {
    // 边界：上游 JSON 错误对象；字段读取全部紧跟 typeof/Number.isFinite 守卫。
    const view = error as UpstreamErrorView;
    if (typeof view.type === 'string' && SAFE_ERROR_TYPE.test(view.type)) {
      const safeType = sanitizeErrorText(view.type, secrets, redactValues);
      if (SAFE_ERROR_TYPE.test(safeType)) type = safeType;
    }
    if (typeof view.code === 'string' && view.code) {
      code = sanitizeErrorText(view.code, secrets, redactValues).slice(0, 64);
    } else if (typeof view.code === 'number' && Number.isFinite(view.code)) {
      code = String(view.code);
    }
    if (typeof view.message === 'string') message = view.message;
  }
  if (!message && typeof fallbackMessage === 'string') message = fallbackMessage;
  const safe: SafeErrorObject = {
    type,
    message: sanitizeErrorText(message, secrets, redactValues) || STREAM_ERROR_MESSAGE,
  };
  if (code) safe.code = code;
  return safe;
}

function genericSseErrorBlock() {
  return sseEvent('error', {
    type: 'error',
    error: { type: 'api_error', message: STREAM_ERROR_MESSAGE },
  });
}

// SSE 的 event 字段只应携带裸事件名；带空格、URL 或其他内容的 event 行
// 可能夹带上游密钥/地址，按额外行处理，重写时丢弃。
function isSafeSseEventLine(line: string) {
  return /^event:[ \t]*[A-Za-z0-9_.-]*[ \t]*$/.test(line);
}

function collectSseBlockFlags(
  lines: string[],
  secrets: ReadonlyArray<unknown>,
  redactValues: ReadonlyArray<unknown>,
) {
  const isKnownLine = (line: string) =>
    line.startsWith(':') || /^(event|data|id|retry):/.test(line);
  // 未知字段/行在规范里会被客户端忽略，但可能被上游塞入密钥或内部地址；
  // 不能原样转发。注释与 id/retry 行同样可能夹带敏感值，需要脱敏。
  const hasUnknownLine = lines.some((line) => line.trim() !== '' && !isKnownLine(line));
  const hasUnsafeEventLine = lines.some(
    (line) => line.trim() !== '' && line.startsWith('event:') && !isSafeSseEventLine(line),
  );
  // 裸事件名本身也可能被塞入密钥（如 `event: sk-...`）；命中脱敏规则时
  // 即使形状合法也要重写。
  const eventLineNeedsRedaction = lines.some(
    (line) =>
      line.startsWith('event:') && sanitizeUpstreamError(line, secrets, redactValues) !== line,
  );
  const hasExtraLine = lines.some(
    (line) => line.trim() !== '' && !line.startsWith('data:') && !isSafeSseEventLine(line),
  );
  const hasEventLine = lines.some((line) => line.startsWith('event:'));
  const errorEvent = lines.some((line) => /^event:\s*error\s*$/i.test(line));
  return {
    hasUnknownLine,
    hasUnsafeEventLine,
    eventLineNeedsRedaction,
    hasExtraLine,
    hasEventLine,
    errorEvent,
  };
}

function rewriteUnknownSseLines(
  lines: string[],
  secrets: ReadonlyArray<unknown>,
  redactValues: ReadonlyArray<unknown>,
) {
  return `${lines
    .filter((line) => {
      if (line.trim() === '') return false;
      if (line.startsWith('data:')) return true;
      // 非裸事件名不保留，避免把 event 字段里的任意文本带回去。
      if (line.startsWith('event:')) return isSafeSseEventLine(line);
      return line.startsWith(':') || /^(id|retry):/.test(line);
    })
    .map((line) =>
      line.startsWith('data:') ? line : sanitizeUpstreamError(line, secrets, redactValues),
    )
    .join('\n')}\n\n`;
}

function forwardKnownSseLines(
  lines: string[],
  secrets: ReadonlyArray<unknown>,
  redactValues: ReadonlyArray<unknown>,
) {
  return `${lines
    .filter((line) => line.trim() !== '')
    .map((line) => sanitizeUpstreamError(line, secrets, redactValues))
    .join('\n')}\n\n`;
}

function sanitizeSseDataBlock(
  data: string,
  lines: string[],
  flags: SseBlockFlags,
  secrets: ReadonlyArray<unknown>,
  redactValues: ReadonlyArray<unknown>,
) {
  // OpenAI 风格的结束标记不是 Anthropic 事件，但也没有敏感信息，保持透传；
  // 与其他流式路径一致，任何非 error 事件下的 `[DONE]` 都按结束标记处理
  // （`event: error` + `[DONE]` 仍是矛盾形状，继续按错误降级）。
  // 同一块里夹带其他行、或 event 名本身命中脱敏规则时仍要按合法字段重建。
  const rewriteOrNull = () =>
    flags.hasExtraLine || flags.eventLineNeedsRedaction
      ? rewriteUnknownSseLines(lines, secrets, redactValues)
      : null;
  if (data.trim() === '[DONE]' && !flags.errorEvent) {
    return rewriteOrNull();
  }
  // 纯文本心跳（`data: ping` 等）与注释行等价，不是错误；不能因为不是 JSON
  // 就降级并中断正常流。`event: error` 仍按错误处理；event 名命中脱敏规则
  // 时同样重建，避免把密钥藏在事件名里透传。
  if (!flags.errorEvent && isKeepAliveData(data)) {
    return rewriteOrNull();
  }
  let payload: unknown;
  try {
    payload = JSON.parse(data);
  } catch {
    // Anthropic 的 data 必须是 JSON；带 event 行也不例外。非 JSON 的
    // 错误页/纯文本无法安全脱敏，一律降级为通用错误，不能原样透传。
    return genericSseErrorBlock();
  }
  const plainObject = Boolean(payload && typeof payload === 'object' && !Array.isArray(payload));
  // 标量、数组和无法识别的结构都可能夹带上游地址或密钥；即使带 event 行
  // 也不是合法 Anthropic 事件，统一降级为通用错误。
  if (!plainObject) {
    return genericSseErrorBlock();
  }
  // 边界：上游 SSE data 的 JSON 对象；下游读取 type/error/message 均先经过
  // 对象/非数组守卫，未识别字段不转发。
  const view = payload as { type?: unknown; error?: unknown; message?: unknown };
  // 与非流式 200 判定共用同一规则：error:null/false/0/"" 是正常占位，不算错误，
  // 否则正常的 message_delta 帧会被误判并中断整个流；但占位 error 同时带顶层
  // message、且没有 choices 时，与非流式一样按错误处理，避免带 type 或非 error
  // 事件名的上游把密钥和地址原样透传。
  const errorPayload = hasUpstreamErrorPayload(view) || hasPlaceholderErrorWithMessage(view);
  // Anthropic 事件总是带字符串 type；无 event 行又缺少 type 的 data
  // 无法确认用途，可能夹带上游密钥或地址，统一降级为通用错误。
  const unknownDataOnly = !flags.hasEventLine && typeof view.type !== 'string';
  if (!flags.errorEvent && !errorPayload && !unknownDataOnly) {
    // 正常事件里夹带注释、id/retry 或未知行时，只保留合法字段并脱敏非 data 行，
    // data 内容保持原样；event 名命中脱敏规则时同样重写。
    return rewriteOrNull();
  }
  return sseEvent('error', {
    type: 'error',
    error: sanitizeErrorObject(view.error, view.message, secrets, redactValues),
  });
}

/**
 * 对 SSE 错误块按块脱敏，其他事件尽量保持原始文本转发。
 * 兼容带 `event: error` 的块、缺少 event 行但 data 本身是错误对象的上游，
 * 以及无 event 行且不是合法 Anthropic 事件（对象且带字符串 type）的 data。
 * 没有 data 行的未知文本、正常事件中夹带的未知行不会原样转发；注释与
 * id/retry 行会脱敏后保留。
 */
export function sanitizeSseErrorBlock(
  block: unknown,
  redactValues: ReadonlyArray<unknown> = [],
  secrets: ReadonlyArray<unknown> = [],
) {
  // SSE 允许 CR、LF、CRLF 三种行终止符；先归一化再解析，
  // 避免只带 CR 的错误帧被当成无法识别的块原样透传。
  const lines = String(block).replace(/\r\n?/g, '\n').split('\n');
  const flags = collectSseBlockFlags(lines, secrets, redactValues);
  const data = lines
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).replace(/^ /, ''))
    .join('\n');
  if (!data) {
    // `event: error` 没有 data 也要让客户端看到错误；纯未知文本
    // （代理错误页、误标 text/event-stream 的 JSON 错误体等）同样不能原样回显。
    if (flags.errorEvent || flags.hasUnknownLine || flags.hasUnsafeEventLine) {
      return genericSseErrorBlock();
    }
    // 只含合法字段与注释（如 keep-alive）的块：脱敏后转发。
    return forwardKnownSseLines(lines, secrets, redactValues);
  }
  return sanitizeSseDataBlock(data, lines, flags, secrets, redactValues);
}

/**
 * 清理 OpenAI 兼容上游在 200 SSE 中推送的错误对象。
 * eventName 来自原始 `event:` 行：部分上游只发 `event: error` + `{message}`，
 * 数据本身没有 error/type 字段，仅看 chunk 无法识别。
 */
export function sanitizeOpenAiErrorChunk(
  chunk: unknown,
  redactValues: ReadonlyArray<unknown> = [],
  secrets: ReadonlyArray<unknown> = [],
  eventName: unknown = '',
): AiOpenAiChunk {
  const normalizedEvent = String(eventName || '')
    .trim()
    .toLowerCase();
  const isErrorEvent = normalizedEvent === 'error';
  const hasNamedEvent = normalizedEvent !== '';
  if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk)) {
    // 无 event 行的 data-only 帧按 F-02 保持纯中继；具名事件（包括 event: error）
    // 下的标量/数组无法确认语义，可能夹带上游密钥或地址，统一降级为通用错误。
    if (!isErrorEvent && !hasNamedEvent) return chunk as AiOpenAiChunk;
    return {
      error: {
        type: 'api_error',
        message:
          (isErrorEvent && typeof chunk === 'string'
            ? sanitizeErrorText(chunk, secrets, redactValues)
            : '') || STREAM_ERROR_MESSAGE,
      },
    };
  }
  // OpenAI 标准错误块带 error；部分兼容上游只发 { type:"error", message }、{ object:"error", message }，或把字段放在 `event: error` 帧里。error 为 null/false/"" 常见于正常 chunk 的占位字段，只有同时没有 choices、且顶层带 message 时才按错误处理，避免把正常流式数据误判成错误。
  const view = chunk as OpenAiChunkView;
  const errorField = Object.hasOwn(chunk, 'error');
  const errorChunk =
    view.type === 'error' ||
    view.object === 'error' ||
    hasMeaningfulUpstreamError(view.error) ||
    (errorField &&
      !Array.isArray(view.choices) &&
      typeof view.message === 'string' &&
      view.message.trim() !== '');
  if (!isErrorEvent && !errorChunk) return chunk as AiOpenAiChunk;
  if (typeof view.error === 'string') {
    return {
      error:
        sanitizeErrorText(view.error, secrets, redactValues) ||
        (typeof view.message === 'string'
          ? sanitizeErrorText(view.message, secrets, redactValues)
          : '') ||
        STREAM_ERROR_MESSAGE,
    };
  }
  if (!view.error && view.type !== 'error') {
    // `event: error` + `{message}`，或 `{error:null,message}`：整个 chunk
    // 都按不透明的错误对象处理，只保留 type/code/message 白名单字段。
    return {
      error: sanitizeErrorObject(chunk, view.message, secrets, redactValues),
    };
  }
  return {
    error: sanitizeErrorObject(view.error, view.message, secrets, redactValues),
  };
}

const SSE_KEEP_ALIVE_VALUES = new Set([
  'ping',
  'pong',
  'keep-alive',
  'keepalive',
  'heartbeat',
  'noop',
]);

function isKeepAliveData(data: unknown) {
  return SSE_KEEP_ALIVE_VALUES.has(
    String(data ?? '')
      .trim()
      .toLowerCase(),
  );
}

/**
 * 部分兼容上游用 `data: ping` / `data: heartbeat` 这类纯文本帧做 SSE 心跳，
 * 而不是规范的注释行（`: ping`）。心跳没有协议语义，也不是错误；如果按
 * “非 JSON data 无法转换”降级，会把一条正常流截断。`event: error` 除外，
 * 错误事件里的非 JSON data 仍按错误处理。
 */
export function isSseKeepAliveFrame(frame: unknown) {
  if (!frame || typeof frame !== 'object') return false;
  const view = frame as SseFrameView;
  if (
    String(view.event || '')
      .trim()
      .toLowerCase() === 'error'
  )
    return false;
  return isKeepAliveData(view.data);
}

export { sanitizeErrorText };
