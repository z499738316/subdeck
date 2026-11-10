import { AiUpstreamError } from '../../errors.js';
import { TTS_MAX_AUDIO_BYTES } from '../../constants.js';

export function assertTtsResponseBody(response, message) {
  if (!response?.body) {
    throw new AiUpstreamError(message, { status: 502, retryable: true });
  }
}

export function openTtsReadable(response, message) {
  const reader = typeof response.body.getReader === 'function' ? response.body.getReader() : null;
  const iterator = reader ? null : response.body[Symbol.asyncIterator]?.();
  if (!reader && !iterator) {
    throw new AiUpstreamError(message, { status: 502, retryable: true });
  }
  return { reader, iterator };
}

export function releaseTtsReader(reader) {
  if (!reader) return;
  try {
    reader.releaseLock();
  } catch {
    /* reader 已被取消或释放 */
  }
}

/**
 * 响应体读取超时器：超时后主动取消底层流，避免连接和上游请求悬挂。
 * 计时器必须保持引用：响应体停滞时没有其他活动句柄，unref 会让进程提前退出而不是返回 504。
 */
export function createResponseTimeout(timeoutMs, errorFactory, onTimeout) {
  const state = { timer: null, timedOut: false, promise: null, error: errorFactory };
  const limit = Number(timeoutMs) > 0 ? Number(timeoutMs) : 0;
  if (limit) {
    state.promise = new Promise((_, reject) => {
      state.timer = setTimeout(() => {
        state.timedOut = true;
        onTimeout();
        reject(state.error());
      }, limit);
    });
  }
  return state;
}

export function clearResponseTimeout(timeout) {
  if (timeout.timer) clearTimeout(timeout.timer);
}

export function auditTtsAudioSize(label, audio, maxAudioBytes = TTS_MAX_AUDIO_BYTES) {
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
