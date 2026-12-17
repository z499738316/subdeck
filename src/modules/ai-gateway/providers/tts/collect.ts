import { HttpError } from '../../../../infra/errors.js';
import { AiUpstreamError } from '../../errors.js';
import {
  readResponseText,
  releaseUpstreamDeadline,
  remainingUpstreamMs,
} from '../../internal/http-primitives.js';
import {
  NONCHAT_TIMEOUTS,
  TTS_MAX_AUDIO_BYTES,
  TTS_MAX_INPUT_CODEPOINTS,
  TTS_MAX_RESPONSE_BYTES,
  VOLC_V1_SUCCESS_CODE,
} from '../../constants.js';
import { ttsConfigError } from './config.js';
import { decodeTtsBase64, ttsContentType, ttsContentTypeForProvider } from './request.js';
import {
  assertTtsResponseBody,
  auditTtsAudioSize,
  clearResponseTimeout,
  createResponseTimeout,
  openTtsReadable,
  releaseTtsReader,
} from './collect-stream.js';
import { collectVolcTtsAudio } from './collect-volc.js';
/** 读取结果与 Web ReadableStream 的 ReadableStreamReadResult 同形（避免新增内置模块 import）。 */
type TtsChunkResult =
  { done: false; value: Uint8Array } | { done: true; value: Uint8Array | undefined };

interface TtsResponseBody {
  getReader?: () => {
    read(): Promise<TtsChunkResult>;
    cancel(): Promise<unknown>;
    releaseLock?(): void;
  };
  [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array>;
}
interface TtsResponseLike {
  headers: { get(name: string): string | null };
  body?: TtsResponseBody | null;
}
interface TtsResolvedRequest {
  format: string;
  characters: number;
}
interface TtsCollectedAudio {
  kind: 'audio';
  audio: Buffer;
  bytes: number;
  contentType: string;
  characters: number;
}
interface TtsJsonPayload {
  code?: unknown;
  message?: unknown;
  data?: { audio?: unknown } | null;
  base_resp?: { status_code?: unknown; status_msg?: unknown } | null;
  extra_info?: { usage_characters?: unknown } | null;
}
interface TtsBinaryReadInput {
  label: string;
  readable: ReturnType<typeof openTtsReadable>;
  signal: AbortSignal | null | undefined;
  timeout: ReturnType<typeof createResponseTimeout>;
  state: { chunks: Buffer[]; total: number };
  maxAudioBytes: number;
  cancelBody: () => Promise<void>;
}
interface TtsBinaryCollectInput {
  label: string;
  response: TtsResponseLike;
  resolved: TtsResolvedRequest;
  signal?: AbortSignal | null;
  timeoutMs?: number;
  maxAudioBytes?: number;
}

interface TtsProviderCollectInput {
  provider: string;
  response: TtsResponseLike;
  resolved: TtsResolvedRequest;
  signal?: AbortSignal | null;
  timeoutMs?: number;
}

async function readTtsJson(
  response: TtsResponseLike,
  label: string,
  timeoutMs: number | undefined,
): Promise<TtsJsonPayload> {
  const text = await readResponseText(response, TTS_MAX_RESPONSE_BYTES, { timeoutMs });
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new AiUpstreamError(`${label} 返回了无法解析的响应`, {
      status: 502,
      retryable: true,
      ttsAudioFailure: 'invalid',
    });
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AiUpstreamError(`${label} 返回了无法解析的响应`, {
      status: 502,
      retryable: true,
      ttsAudioFailure: 'invalid',
    });
  }
  return payload as TtsJsonPayload;
}

function ttsBusinessStatus(message: unknown): number {
  const text = String(message || '');
  if (/余额|balance|欠费|arrear/i.test(text)) return 502;
  if (/quota|concurren|rate.?limit|qps|并发|限流|频率|配额/i.test(text)) return 429;
  if (
    /auth|unauthor|forbidden|permission|鉴权|权限|api.?key|access.?token|invalid.*token|token.*invalid/i.test(
      text,
    )
  ) {
    return 502;
  }
  if (
    /text|文本|length|长度|too long|voice|音色|speaker|param|参数|format|格式|invalid|不合法|不支持/i.test(
      text,
    )
  ) {
    return 400;
  }
  return 502;
}

function ttsBusinessError(label: string, code: unknown, message: unknown): AiUpstreamError {
  const status = ttsBusinessStatus(message);
  return new AiUpstreamError(`${label} 上游返回错误（code ${String(code).slice(0, 32)}）`, {
    status,
    retryable: status === 429 || status >= 500,
  });
}

function decodeTtsHexAudio(value: unknown, label: string): Buffer {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(text)) {
    throw new AiUpstreamError(`${label} 返回了非法的音频数据`, {
      status: 502,
      retryable: true,
      ttsAudioFailure: 'invalid',
    });
  }
  return Buffer.from(text, 'hex');
}

/** 上游 content-type 是否可视为音频；显式 JSON/HTML/文本按 200 非音频处理。 */
function ttsIsAudioContentType(value: unknown): boolean {
  const type = String(value || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (!type) return true;
  return type.startsWith('audio/') || type === 'application/octet-stream';
}

async function readTtsBinaryChunks({
  label,
  readable,
  signal,
  timeout,
  state,
  maxAudioBytes,
  cancelBody,
}: TtsBinaryReadInput): Promise<void> {
  while (true) {
    if (signal?.aborted) throw new HttpError(499, '客户端已断开');
    const next = readable.reader ? readable.reader.read() : readable.iterator.next();
    const step = timeout.promise ? await Promise.race([next, timeout.promise]) : await next;
    // reader.cancel() 可能让挂起的 read 先以 done=true 落地；超时标记优先。
    if (timeout.timedOut) throw timeout.error();
    if (step.done) break;
    const buffer = Buffer.isBuffer(step.value) ? step.value : Buffer.from(step.value);
    state.total += buffer.length;
    if (state.total > maxAudioBytes) {
      void cancelBody();
      throw new AiUpstreamError(
        `${label} 音频超过 ${Math.round(maxAudioBytes / (1024 * 1024))} MB 限制`,
        { status: 502, retryable: true },
      );
    }
    state.chunks.push(buffer);
  }
}

function finishTtsBinaryResponse({
  label,
  response,
  resolved,
  signal,
  state,
  contentTypeHeader,
}: {
  label: string;
  response: TtsResponseLike;
  resolved: TtsResolvedRequest;
  signal: AbortSignal | null | undefined;
  state: { chunks: Buffer[]; total: number };
  contentTypeHeader: string;
}): TtsCollectedAudio {
  if (signal?.aborted) throw new HttpError(499, '客户端已断开');
  if (state.total === 0) {
    throw new AiUpstreamError(`${label} 未返回音频数据`, {
      status: 502,
      retryable: true,
      ttsAudioFailure: 'empty',
    });
  }
  // 上游声明了长度却未按量发送时视为截断，不能把半截音频当成功并计费。
  const declared = Number(response.headers.get('content-length') || 0);
  const encoded = Boolean(response.headers.get('content-encoding'));
  if (declared > 0 && !encoded && state.total !== declared) {
    throw new AiUpstreamError(`${label} 响应不完整（content-length 不一致）`, {
      status: 502,
      retryable: true,
    });
  }
  return {
    kind: 'audio',
    audio: Buffer.concat(state.chunks, state.total),
    bytes: state.total,
    contentType: contentTypeHeader.trim() || ttsContentType(resolved?.format),
    characters: resolved?.characters ?? 0,
  };
}

/**
 * openai/azure 的统一二进制收集器：完整缓冲后再返回。客户端断开、超时、
 * 空音频、content-type 非音频、content-length 不一致都抛错，绝不返回半截音频。
 */
async function collectTtsBinaryResponse({
  label,
  response,
  resolved,
  signal,
  timeoutMs = NONCHAT_TIMEOUTS.tts,
  maxAudioBytes = TTS_MAX_AUDIO_BYTES,
}: TtsBinaryCollectInput): Promise<TtsCollectedAudio> {
  assertTtsResponseBody(response, `${label} 未返回响应内容`);
  const contentTypeHeader = String(response.headers.get('content-type') || '');
  if (!ttsIsAudioContentType(contentTypeHeader)) {
    // 上游 content-type 不进入客户端可见文案（固定文案）。
    throw new AiUpstreamError(`${label} 返回了非音频内容`, {
      status: 502,
      retryable: true,
      ttsAudioFailure: 'invalid',
    });
  }
  // 边界：assertTtsResponseBody 已保证 body 存在（与 base 同一调用顺序）。
  const readable = openTtsReadable(
    response as Parameters<typeof openTtsReadable>[0],
    `${label} 未返回可读响应内容`,
  );
  const cancelBody = async (): Promise<void> => {
    try {
      if (readable.reader) await readable.reader.cancel();
      else await readable.iterator.return?.();
    } catch {
      /* 已结束或已被取消 */
    }
  };
  const timeout = createResponseTimeout(
    timeoutMs,
    () => new AiUpstreamError(`${label} 上游响应超时`, { status: 504, retryable: true }),
    () => {
      void cancelBody();
    },
  );
  const state: { chunks: Buffer[]; total: number } = { chunks: [], total: 0 };
  try {
    await readTtsBinaryChunks({
      label,
      readable,
      signal,
      timeout,
      state,
      maxAudioBytes,
      cancelBody,
    });
  } catch (err) {
    if (timeout.timedOut && !(err instanceof AiUpstreamError)) throw timeout.error();
    if (err instanceof HttpError || err instanceof AiUpstreamError) throw err;
    if (signal?.aborted) throw new HttpError(499, '客户端已断开');
    throw new AiUpstreamError(`${label} 响应读取失败`, { status: 502, retryable: true });
  } finally {
    clearResponseTimeout(timeout);
    releaseTtsReader(readable.reader);
  }
  return finishTtsBinaryResponse({ label, response, resolved, signal, state, contentTypeHeader });
}

async function collectVolcV1Tts({
  response,
  resolved,
  timeoutMs,
}: {
  response: TtsResponseLike;
  resolved: TtsResolvedRequest;
  timeoutMs: number | undefined;
}): Promise<TtsCollectedAudio> {
  const payload = await readTtsJson(response, '火山 v1 TTS', timeoutMs);
  const code = Number(payload.code);
  if (code !== VOLC_V1_SUCCESS_CODE) {
    throw ttsBusinessError('火山 v1 TTS', code, payload.message);
  }
  const audioData: unknown = payload.data;
  if (typeof audioData !== 'string' || !audioData.trim()) {
    // 缺失/空 data 属于“空音频”，不是“解码失败”。
    throw new AiUpstreamError('火山 v1 TTS 未返回音频数据', {
      status: 502,
      retryable: true,
      ttsAudioFailure: 'empty',
    });
  }
  const audio = auditTtsAudioSize('火山 v1 TTS', decodeTtsBase64(audioData, '火山 v1 TTS'));
  return {
    kind: 'audio',
    audio,
    bytes: audio.length,
    contentType: ttsContentTypeForProvider('volcengine-v1', resolved.format),
    characters: resolved.characters,
  };
}

async function collectMinimaxTts({
  response,
  resolved,
  timeoutMs,
}: {
  response: TtsResponseLike;
  resolved: TtsResolvedRequest;
  timeoutMs: number | undefined;
}): Promise<TtsCollectedAudio> {
  const payload = await readTtsJson(response, 'MiniMax TTS', timeoutMs);
  const baseResp = payload.base_resp;
  if (baseResp && typeof baseResp === 'object' && Number(baseResp.status_code) !== 0) {
    throw ttsBusinessError('MiniMax TTS', baseResp.status_code, baseResp.status_msg);
  }
  const audioValue = payload.data?.audio;
  if (typeof audioValue !== 'string' || !audioValue.trim()) {
    throw new AiUpstreamError('MiniMax TTS 未返回音频数据', {
      status: 502,
      retryable: true,
      ttsAudioFailure: 'empty',
    });
  }
  if (/^https?:\/\//i.test(audioValue.trim())) {
    throw new AiUpstreamError('MiniMax TTS 返回了音频 URL；本期只接受 hex 音频，不返回 302', {
      status: 502,
      retryable: true,
    });
  }
  const usage = Number(payload.extra_info?.usage_characters);
  // 正常口径优先上游 usage_characters；入站文本上限 300 码点，
  // 上游异常放大时按该上限夹取，避免单次异常响应无限计费。
  const characters =
    Number.isInteger(usage) && usage > 0
      ? Math.min(usage, TTS_MAX_INPUT_CODEPOINTS)
      : resolved.characters;
  const audio = auditTtsAudioSize('MiniMax TTS', decodeTtsHexAudio(audioValue, 'MiniMax TTS'));
  return {
    kind: 'audio',
    audio,
    bytes: audio.length,
    contentType: ttsContentTypeForProvider('minimax', resolved.format),
    characters,
  };
}

/** 解析适配型 provider 的响应并完整缓冲音频；失败不返回半截音频。 */
export async function collectTtsProviderResponse({
  provider,
  response,
  resolved,
  signal,
  timeoutMs = NONCHAT_TIMEOUTS.tts,
}: TtsProviderCollectInput): Promise<TtsCollectedAudio> {
  // 响应体读取共享上游总 deadline：释放 fetch 级计时器并按剩余时间计时，
  // 避免计时器先 abort 误判为 502 读取失败，也避免连接测试路径计时器残留。
  const remainingMs = remainingUpstreamMs(response);
  releaseUpstreamDeadline(response);
  const bodyTimeoutMs =
    remainingMs === undefined ? timeoutMs : Math.max(1, Math.floor(remainingMs));
  if (provider === 'openai' || provider === 'azure') {
    return collectTtsBinaryResponse({
      label: provider === 'azure' ? 'Azure TTS' : 'OpenAI TTS',
      response,
      resolved,
      signal,
      timeoutMs: bodyTimeoutMs,
    });
  }
  if (provider === 'volcengine-v3') {
    const collected = await collectVolcTtsAudio(response, { signal, timeoutMs: bodyTimeoutMs });
    return {
      kind: 'audio',
      ...collected,
      contentType: ttsContentTypeForProvider(provider, resolved.format),
      characters: resolved.characters,
    };
  }
  if (provider === 'volcengine-v1') {
    return collectVolcV1Tts({ response, resolved, timeoutMs: bodyTimeoutMs });
  }
  if (provider === 'minimax') {
    return collectMinimaxTts({ response, resolved, timeoutMs: bodyTimeoutMs });
  }
  throw ttsConfigError(`provider「${provider}」没有二进制响应适配器`);
}

export { collectVolcTtsAudio };
