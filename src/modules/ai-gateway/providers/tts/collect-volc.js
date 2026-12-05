import { HttpError } from '../../../../infra/errors.js';
import { AiUpstreamError } from '../../errors.js';
import {
  NONCHAT_TIMEOUTS,
  TTS_MAX_AUDIO_BYTES,
  TTS_MAX_LINE_BYTES,
  TTS_MAX_RESPONSE_BYTES,
  VOLC_TTS_SUCCESS_CODE,
} from '../../constants.js';
import { decodeTtsBase64 } from './request.js';
import {
  assertTtsResponseBody,
  clearResponseTimeout,
  createResponseTimeout,
  openTtsReadable,
  releaseTtsReader,
} from './collect-stream.js';

function volcTtsCodeError(code, message) {
  if (code === 40402003) {
    return new AiUpstreamError('火山 TTS 文本超出上游限制，请分段后再试', {
      status: 400,
      retryable: false,
    });
  }
  if (code === 45000000) {
    if (/quota|concurrency|rate.?limit|qps|并发|限流|频率/i.test(message)) {
      return new AiUpstreamError('火山 TTS 上游配额或并发受限，请稍后重试', {
        status: 429,
        retryable: true,
      });
    }
    return new AiUpstreamError('火山 TTS 上游拒绝请求（可能为音色权限或 Resource ID 不匹配）', {
      status: 502,
      retryable: true,
    });
  }
  if (code >= 50000000) {
    return new AiUpstreamError(`火山 TTS 上游返回错误（code ${code}）`, {
      status: 502,
      retryable: true,
    });
  }
  return null;
}

function handleVolcTtsLine(line, state, maxAudioBytes) {
  const text = line.toString('utf8').trim();
  if (!text) return;
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new AiUpstreamError('火山 TTS 返回了无法解析的响应', {
      status: 502,
      retryable: true,
      ttsAudioFailure: 'invalid',
    });
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AiUpstreamError('火山 TTS 返回了无法解析的响应', {
      status: 502,
      retryable: true,
      ttsAudioFailure: 'invalid',
    });
  }
  const code = Number(payload.code);
  if (code === VOLC_TTS_SUCCESS_CODE) state.sawEnd = true;
  else if (Number.isFinite(code) && code !== 0) {
    const error = volcTtsCodeError(code, String(payload.message || ''));
    if (error) throw error;
  }
  if (typeof payload.data === 'string' && payload.data.length > 0) {
    const chunk = decodeTtsBase64(payload.data, '火山 TTS');
    state.audioBytes += chunk.length;
    if (state.audioBytes > maxAudioBytes) {
      throw new AiUpstreamError(
        `火山 TTS 音频超过 ${Math.round(maxAudioBytes / (1024 * 1024))} MB 限制`,
        { status: 502, retryable: true },
      );
    }
    state.audioChunks.push(chunk);
  }
}

function appendVolcTtsChunk(state, buffer, limits) {
  state.rawBytes += buffer.length;
  if (state.rawBytes > limits.maxRawBytes) {
    throw new AiUpstreamError(
      `火山 TTS 响应超过 ${Math.round(limits.maxRawBytes / (1024 * 1024))} MB 限制`,
      { status: 502, retryable: true },
    );
  }
  state.pending = state.pending.length ? Buffer.concat([state.pending, buffer]) : buffer;
  let newline = state.pending.indexOf(0x0a);
  while (newline >= 0) {
    const line = state.pending.subarray(0, newline);
    state.pending = state.pending.subarray(newline + 1);
    if (line.length > limits.maxLineBytes) {
      throw new AiUpstreamError('火山 TTS 单行响应超过限制', {
        status: 502,
        retryable: true,
      });
    }
    // 兼容 \r\n。
    handleVolcTtsLine(
      line.length && line[line.length - 1] === 0x0d ? line.subarray(0, -1) : line,
      state,
      limits.maxAudioBytes,
    );
    newline = state.pending.indexOf(0x0a);
  }
  if (state.pending.length > limits.maxLineBytes) {
    throw new AiUpstreamError('火山 TTS 单行响应超过限制', {
      status: 502,
      retryable: true,
    });
  }
}

async function readVolcTtsAudio({ reader, iterator, signal, timeout, state, limits }) {
  while (true) {
    if (signal?.aborted) throw new HttpError(499, '客户端已断开');
    const next = reader ? reader.read() : iterator.next();
    const step = timeout.promise ? await Promise.race([next, timeout.promise]) : await next;
    // reader.cancel() 可能让挂起的 read 先以 done=true 落地；超时标记优先。
    if (timeout.timedOut) throw timeout.error();
    if (step.done) break;
    const chunk = step.value;
    appendVolcTtsChunk(state, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk), limits);
  }
  if (state.pending.length) {
    handleVolcTtsLine(
      state.pending.length && state.pending[state.pending.length - 1] === 0x0d
        ? state.pending.subarray(0, -1)
        : state.pending,
      state,
      limits.maxAudioBytes,
    );
  }
}

function finishVolcTtsAudio(state) {
  if (!state.sawEnd) {
    throw new AiUpstreamError('火山 TTS 未返回结束标记', { status: 502, retryable: true });
  }
  if (state.audioBytes === 0) {
    throw new AiUpstreamError('火山 TTS 未返回音频数据', {
      status: 502,
      retryable: true,
      ttsAudioFailure: 'empty',
    });
  }
  return {
    audio: Buffer.concat(state.audioChunks, state.audioBytes),
    bytes: state.audioBytes,
  };
}

/**
 * 逐行解析火山 NDJSON 并完整缓冲音频。任何非法行、错误码、超限、缺结束标记
 * 或空音频都抛错，调用方不得返回部分音频。
 */
export async function collectVolcTtsAudio(
  response,
  {
    signal,
    timeoutMs = NONCHAT_TIMEOUTS.tts,
    maxAudioBytes = TTS_MAX_AUDIO_BYTES,
    maxRawBytes = TTS_MAX_RESPONSE_BYTES,
    maxLineBytes = TTS_MAX_LINE_BYTES,
  } = {},
) {
  assertTtsResponseBody(response, '火山 TTS 未返回响应内容');
  const { reader, iterator } = openTtsReadable(response, '火山 TTS 未返回可读响应内容');
  const timeout = createResponseTimeout(
    timeoutMs,
    () => new AiUpstreamError('火山 TTS 上游响应超时', { status: 504, retryable: true }),
    () => {
      if (reader) reader.cancel().catch(() => {});
      else iterator.return?.().catch?.(() => {});
    },
  );
  const state = {
    pending: Buffer.alloc(0),
    rawBytes: 0,
    audioBytes: 0,
    sawEnd: false,
    audioChunks: [],
  };
  try {
    await readVolcTtsAudio({
      reader,
      iterator,
      signal,
      timeout,
      state,
      limits: { maxRawBytes, maxLineBytes, maxAudioBytes },
    });
  } catch (err) {
    if (timeout.timedOut && !(err instanceof AiUpstreamError)) throw timeout.error();
    if (err instanceof HttpError || err instanceof AiUpstreamError) throw err;
    if (signal?.aborted) throw new HttpError(499, '客户端已断开');
    throw new AiUpstreamError('火山 TTS 响应读取失败', { status: 502, retryable: true });
  } finally {
    clearResponseTimeout(timeout);
    releaseTtsReader(reader);
  }
  if (signal?.aborted) throw new HttpError(499, '客户端已断开');
  return finishVolcTtsAudio(state);
}
