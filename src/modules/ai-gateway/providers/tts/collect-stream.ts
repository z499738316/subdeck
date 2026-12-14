import { AiUpstreamError } from '../../errors.js';
import { TTS_MAX_AUDIO_BYTES } from '../../constants.js';

/** 响应体读取 seam：真实 Web ReadableStream 与测试注入对象都按 getReader/异步迭代器形状使用。 */
/** 读取结果与 Web ReadableStream 的 ReadableStreamReadResult 同形（避免新增内置模块 import）。 */
type TtsChunkResult =
  { done: false; value: Uint8Array } | { done: true; value: Uint8Array | undefined };

interface TtsBodyReader {
  read(): Promise<TtsChunkResult>;
  cancel(): Promise<unknown>;
  releaseLock?(): void;
}

interface TtsResponseBody {
  getReader?: () => TtsBodyReader;
  [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array>;
}

interface TtsHeadersReader {
  get(name: string): string | null;
}

interface TtsResponseLike {
  headers: TtsHeadersReader;
  body?: TtsResponseBody | null;
}

interface TtsResponseWithBody extends TtsResponseLike {
  body: TtsResponseBody;
}

/** reader 与 iterator 恰有一个非空；判别联合保证消费方无需非空断言。 */
type TtsReadableSource =
  { reader: TtsBodyReader; iterator: null } | { reader: null; iterator: AsyncIterator<Uint8Array> };

export function assertTtsResponseBody(
  response: TtsResponseLike | null | undefined,
  message: string,
): void {
  if (!response?.body) {
    throw new AiUpstreamError(message, { status: 502, retryable: true });
  }
}

export function openTtsReadable(response: TtsResponseWithBody, message: string): TtsReadableSource {
  const reader = typeof response.body.getReader === 'function' ? response.body.getReader() : null;
  if (reader) return { reader, iterator: null };
  const iterator = response.body[Symbol.asyncIterator]?.();
  if (!iterator) {
    throw new AiUpstreamError(message, { status: 502, retryable: true });
  }
  return { reader: null, iterator };
}

export function releaseTtsReader(reader: TtsBodyReader | null) {
  if (!reader) return;
  try {
    reader.releaseLock?.();
  } catch {
    /* reader 已被取消或释放 */
  }
}

interface TtsResponseTimeout {
  timer: ReturnType<typeof setTimeout> | null;
  timedOut: boolean;
  promise: Promise<never> | null;
  error: () => Error;
}

/**
 * 响应体读取超时器：超时后主动取消底层流，避免连接和上游请求悬挂。
 * 计时器必须保持引用：响应体停滞时没有其他活动句柄，unref 会让进程提前退出而不是返回 504。
 */
export function createResponseTimeout(
  timeoutMs: unknown,
  errorFactory: () => Error,
  onTimeout: () => void,
): TtsResponseTimeout {
  const state: TtsResponseTimeout = {
    timer: null,
    timedOut: false,
    promise: null,
    error: errorFactory,
  };
  const limit = Number(timeoutMs) > 0 ? Number(timeoutMs) : 0;
  if (limit) {
    state.promise = new Promise<never>((_, reject) => {
      state.timer = setTimeout(() => {
        state.timedOut = true;
        onTimeout();
        reject(state.error());
      }, limit);
    });
  }
  return state;
}

export function clearResponseTimeout(timeout: TtsResponseTimeout) {
  if (timeout.timer) clearTimeout(timeout.timer);
}

export function auditTtsAudioSize(
  label: string,
  audio: Buffer,
  maxAudioBytes = TTS_MAX_AUDIO_BYTES,
) {
  if (!audio || audio.length === 0) {
    throw new AiUpstreamError(`${label} 未返回音频数据`, {
      status: 502,
      retryable: true,
      ttsAudioFailure: 'empty',
    });
  }
  if (audio.length > maxAudioBytes) {
    throw new AiUpstreamError(
      `${label} 音频超过 ${Math.round(maxAudioBytes / (1024 * 1024))} MB 限制`,
      { status: 502, retryable: true },
    );
  }
  return audio;
}
