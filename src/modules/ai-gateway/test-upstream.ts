import {
  aiEndpointInfo,
  aiEndpointSemantic,
  aiModelTypeInfo,
  defaultAiEndpointsForModelType,
  inferAiModelType,
  normalizeAiAuthMode,
  normalizeAiModelType,
} from '../../shared/ai/protocol/index.js';
import { aiModelRows } from '../../shared/ai/models.js';
import {
  buildTtsUpstreamRequest,
  collectTtsProviderResponse,
  resolveTtsProvider,
  resolveTtsRequest,
} from './providers/tts/index.js';
import { ttsContentTypeForProvider } from './providers/tts/request.js';
import { HttpError } from '../../infra/errors.js';
import {
  TEST_TIMEOUT_MS,
  TTS_TEST_AUDIO_MAX_BYTES,
  TTS_TEST_AUDIO_TEXT,
} from './test-constants.js';
import { AiUpstreamError } from './errors.js';
import {
  readResponseText,
  sanitizeUpstreamError,
  upstreamRedactValues,
  upstreamSecretCandidates,
} from './internal/http-primitives.js';
import { fetchAiUpstream, fetchAiUpstreamRaw } from './internal/upstream-fetch.js';
import {
  NONCHAT_TEST_TIMEOUTS,
  TTS_TEST_AUDIO_FAILURE_CODES,
  testEndpointBody,
  typedProbe,
  validateTestResponse,
  validateTypedProbe,
} from './internal/test-probes.js';
import type { AiModelEndpoint, AiModelResource, AiModelRow } from '../../types/ai.js';
type C = AiModelResource;
type E = AiModelEndpoint;
type F = Parameters<typeof fetchAiUpstream>[0]['fetchImpl'];
type Sig = AbortSignal | null;
type Res = { id?: unknown; ai?: C | null };
type A1 = { config: C; key: string | undefined; signal?: Sig; endpoint: E };
type A3 = A1 & { semantic: string; timeoutMs?: number; fetchImpl?: F };
type A4 = A1 & { modelType: string; results: R[] };
type A5 = A4 & { endpointTimeoutMs?: number; fetchImpl?: F };
type A6 = A3 & A5 & { started: number; label: string };
type A7 = A3 & { label: string; includeAudio?: boolean };
type A8 = { label: string; key: string | undefined; config: C; semantic: string | null };
type A9 = { resource?: Res | null; ai?: C | null; apiKey?: unknown; signal?: Sig };
type A10 = A9 & { resolveKey?: unknown; fetchImpl?: F };
type A11 = A10 & { endpointTimeoutMs?: number; deadlineAt?: number; now?: () => number };
type A12 = { config: C; apiKey: unknown; modelRowId?: unknown; signal?: Sig };
type A13 = A12 & { timeoutMs?: number; fetchImpl?: F };
type A14 = A7 & { modelType: string };
type R = { type?: unknown; ok: boolean; latencyMs: number; status: unknown; audioBytes?: number };
type T = { audio?: string; audioContentType?: string; audioBytes: number; tooLarge?: boolean };
type Collected = { contentType?: unknown; bytes: number; audio: Buffer };
type Picked = { row: AiModelRow } | { error: string };
type KeyResolver = (id: unknown) => { key?: string } | null | undefined;
type TtsResolved = ReturnType<typeof resolveTtsRequest>;
const NONCHAT_TIMEOUTS = NONCHAT_TEST_TIMEOUTS as Record<string, number>;
const TTS_AUDIO_FAILURE_CODES = TTS_TEST_AUDIO_FAILURE_CODES as Record<string, string>;
const CHAT_SEMANTICS = ['openai', 'anthropic', 'openai-response', 'openai-response-compact'];
/** 端点对应上游协议（与原 routing/candidates 的 endpointWire 同语义）。 */
function endpointWire(endpoint: E) {
  return aiEndpointSemantic(endpoint) === 'anthropic' ? 'anthropic' : 'openai';
}
/** 测试密钥：提交的 apiKey 优先，否则第一个启用密钥；auth=none 不发送。 */
function resolveTestKey(resource: unknown, config: C, apiKey: unknown, resolveKey: unknown) {
  const resourceView = resource as Res | null;
  const submitted = String(apiKey || '');
  if (submitted || normalizeAiAuthMode(config.auth) === 'none') return submitted;
  if (!resourceView?.id || typeof resolveKey !== 'function') {
    throw new HttpError(400, '请先新增并启用一个密钥，或选择「上游不需要鉴权」');
  }
  const entry = (resolveKey as KeyResolver)(resourceView.id);
  if (!entry) {
    throw new HttpError(400, '请先新增并启用一个密钥，或选择「上游不需要鉴权」');
  }
  return entry.key;
}
function testModelType(config: C) {
  return config.modelType ? normalizeAiModelType(config.modelType) : inferAiModelType(config);
}
/** 端点可选：未配置时按行有效类型+资源 protocol 派生默认端点（与网关/保存回退一致）。 */
function testEndpoints(config: C, modelType: string) {
  return Array.isArray(config.endpoints) && config.endpoints.length
    ? (config.endpoints as E[])
    : defaultAiEndpointsForModelType(modelType, config.protocol);
}
function assertEndpointMatchesModelType(semantic: string, label: string, modelType: string) {
  const chatSemantic = CHAT_SEMANTICS.includes(semantic);
  if (modelType !== 'chat' && chatSemantic) {
    throw new HttpError(
      400,
      `端点「${label}」是对话端点，与模型类型「${aiModelTypeInfo(modelType)?.label || modelType}」不匹配`,
    );
  }
  if (modelType === 'chat' && !chatSemantic) {
    throw new HttpError(400, `端点「${label}」不是对话端点，与模型类型「对话」不匹配`);
  }
  return chatSemantic;
}
async function probeChatEndpoint({
  config,
  key,
  signal,
  endpoint,
  semantic,
  timeoutMs = TEST_TIMEOUT_MS,
  fetchImpl = null,
}: A3) {
  const response = await fetchAiUpstream({
    ai: config,
    apiKey: key,
    body: testEndpointBody(semantic, config.model),
    stream: false,
    clientHeaders: {},
    signal,
    timeoutMs,
    endpointPath: endpoint.path,
    method: endpoint.method,
    wire: endpointWire(endpoint),
    fetchImpl,
  });
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  const text = await readResponseText(response, undefined, { timeoutMs });
  validateTestResponse(semantic, contentType, text);
  return response;
}
function buildSpeechProbe(config: C, key: string | undefined) {
  const provider = resolveTtsProvider(config);
  // 固定试听短句；不接受自定义文本，也不额外指定 voice（沿用 defaultVoice/§7 回退）。
  const probeBody: Record<string, unknown> = {
    model: config.model,
    input: TTS_TEST_AUDIO_TEXT,
    response_format: 'mp3',
  };
  if (provider === 'openai' || provider === 'azure') {
    // 连接测试只需要打通上游；未配置默认音色时用 OpenAI 通用音色探测。
    const typeConfig = config.typeConfig;
    const configVoice =
      typeof typeConfig?.defaultVoice === 'string' ? typeConfig.defaultVoice.trim() : '';
    probeBody.voice = configVoice || 'alloy';
  }
  const resolved = resolveTtsRequest({ ai: config }, probeBody);
  const prepared = buildTtsUpstreamRequest({
    ai: config,
    body: probeBody,
    resolved,
    apiKey: key,
  });
  return { provider, resolved, prepared };
}
function buildSpeechTestAudio(
  collected: Collected,
  resolved: TtsResolved,
  includeAudio: unknown,
): T | null {
  if (!includeAudio) return null;
  // 试听音频只取本次测试已收集的响应；>2MiB 不生成 Base64、不返回半截。
  const audioContentType =
    String(collected.contentType || '')
      .split(';')[0]
      .trim()
      .toLowerCase() || ttsContentTypeForProvider(resolved.provider, resolved.format);
  return collected.bytes <= TTS_TEST_AUDIO_MAX_BYTES
    ? {
        audio: collected.audio.toString('base64'),
        audioContentType,
        audioBytes: collected.bytes,
      }
    : { audioBytes: collected.bytes, tooLarge: true };
}
async function probeSpeechEndpoint({
  config,
  key,
  signal,
  endpoint,
  timeoutMs,
  includeAudio,
  fetchImpl = null,
}: A7) {
  const { provider, resolved, prepared } = buildSpeechProbe(config, key);
  const response = await fetchAiUpstreamRaw({
    ai: config,
    apiKey: key,
    body: prepared.body,
    contentType: prepared.contentType,
    signal,
    timeoutMs,
    endpointPath: prepared.endpointPath || endpoint.path,
    method: endpoint.method || 'POST',
    accept: '*/*',
    headers: prepared.headers || null,
    authorization: prepared.authorization !== false,
    authFailureHint: prepared.authFailureHint || '',
    statusMap: (prepared.statusMap || null) as Record<string, unknown> | null,
    fetchImpl,
  });
  const responseStatus = response.status;
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  // 所有 provider 都解码完整音频；MiniMax URL 与 200 非音频在这里失败。
  const collected = await collectTtsProviderResponse({
    provider,
    response,
    resolved,
    signal,
    timeoutMs,
  });
  const audioBytes = collected.bytes;
  return {
    response,
    responseStatus,
    contentType,
    audioBytes,
    testAudio: buildSpeechTestAudio(collected, resolved, includeAudio),
  };
}
async function probeTypedEndpoint({
  config,
  key,
  signal,
  endpoint,
  semantic,
  timeoutMs,
  label,
  fetchImpl = null,
}: A7) {
  const probe = typedProbe(semantic, config.model, config.typeConfig);
  if (!probe) {
    throw new HttpError(400, `端点「${label}」暂不支持类型化连接测试`);
  }
  const payload = probe as Record<string, unknown>;
  const response = await fetchAiUpstreamRaw({
    ai: config,
    apiKey: key,
    body: payload.body,
    contentType: payload.contentType as string,
    signal,
    timeoutMs,
    endpointPath: endpoint.path,
    method: endpoint.method || 'POST',
    accept: 'application/json',
    headers: (payload.headers || null) as Record<string, unknown> | null,
    authorization: payload.authorization !== false,
    authFailureHint: (payload.authFailureHint as string) || '',
    badGatewayStatuses: payload.badGatewayStatuses || null,
    fetchImpl,
  });
  const responseStatus = response.status;
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  const text = await readResponseText(response, undefined, { timeoutMs });
  validateTypedProbe(semantic, text);
  return { response, responseStatus, contentType, audioBytes: 0, testAudio: null as T | null };
}
function probeNonChatEndpoint(context: A7) {
  if (context.semantic === 'audio-speech') return probeSpeechEndpoint(context);
  return probeTypedEndpoint(context);
}
function recordEndpointSuccess(
  results: R[],
  endpoint: E,
  started: number,
  status: unknown,
  audioBytes: number,
) {
  results.push({
    type: endpoint.type,
    ok: true,
    latencyMs: Date.now() - started,
    status,
    ...(audioBytes > 0 ? { audioBytes } : {}),
  });
}
function buildEndpointTestError(err: unknown, { label, key, config, semantic }: A8) {
  if (err instanceof HttpError) return err;
  const status = err instanceof AiUpstreamError && err.status === 504 ? 504 : 502;
  const detail =
    err instanceof AiUpstreamError && err.detail
      ? err.detail
      : (err as { message?: unknown }).message;
  const audioFailureCode =
    semantic === 'audio-speech' && err instanceof AiUpstreamError && err.ttsAudioFailure
      ? TTS_AUDIO_FAILURE_CODES[err.ttsAudioFailure]
      : '';
  // 空音频/解码失败只在管理员测试路径转成固定 code；公开 /ai 仍只用通用错误形态。组合 Key 的两段都要脱敏；连接测试同样不能把上游地址/主机带进管理端文案。
  return new HttpError(
    status,
    `端点「${label}」测试失败：${sanitizeUpstreamError(
      detail,
      upstreamSecretCandidates(key),
      upstreamRedactValues(config),
    )}`,
    audioFailureCode ? { code: audioFailureCode } : {},
  );
}
/** B3c 管理员测试可传入每端点上限；默认沿用各语义原超时（旧行为不变）。 */
function capEndpointTimeout(defaultMs: number, override: unknown) {
  const value = Number(override);
  if (!Number.isFinite(value) || value <= 0) return defaultMs;
  return Math.min(defaultMs, value);
}
async function runNonChatTest({
  config,
  key,
  signal,
  endpoint,
  semantic,
  modelType,
  results,
  started,
  fetchImpl,
  endpointTimeoutMs,
  label,
}: A6) {
  const timeoutMs = capEndpointTimeout(
    NONCHAT_TIMEOUTS[semantic] || TEST_TIMEOUT_MS,
    endpointTimeoutMs,
  );
  const probe = await probeNonChatEndpoint({
    config,
    key,
    signal,
    endpoint,
    semantic,
    timeoutMs,
    label,
    includeAudio: modelType === 'tts' && results.length === 0,
    fetchImpl,
  });
  recordEndpointSuccess(
    results,
    endpoint,
    started,
    probe.responseStatus || probe.response.status,
    probe.audioBytes,
  );
  return probe.testAudio;
}
async function runEndpointTest({
  config,
  key,
  signal,
  endpoint,
  modelType,
  results,
  fetchImpl,
  endpointTimeoutMs = 0,
}: A5) {
  const semantic = aiEndpointSemantic(endpoint);
  const label = aiEndpointInfo(endpoint.type)?.label || endpoint.type;
  const started = Date.now();
  try {
    if (!semantic) {
      throw new HttpError(400, `端点「${label}」无法判断协议，请检查端点类型或路径`);
    }
    const chatSemantic = assertEndpointMatchesModelType(semantic, label, modelType);
    if (semantic === 'openai-video') {
      throw new HttpError(400, '视频类型暂不支持连接测试；请用 /v1/videos 创建任务验证');
    }
    if (chatSemantic) {
      const response = await probeChatEndpoint({
        config,
        key,
        signal,
        endpoint,
        semantic,
        timeoutMs: capEndpointTimeout(TEST_TIMEOUT_MS, endpointTimeoutMs),
        fetchImpl,
      });
      recordEndpointSuccess(results, endpoint, started, response.status, 0);
      return null;
    }
    const audio = await runNonChatTest({
      config,
      key,
      signal,
      endpoint,
      semantic,
      modelType,
      results,
      started,
      fetchImpl,
      endpointTimeoutMs,
      label,
    });
    return audio;
  } catch (err) {
    throw buildEndpointTestError(err, { label, key, config, semantic });
  }
}
function buildTestResult(config: C, results: R[], testAudio: T | null) {
  const first = results[0] || { type: config.protocol, status: 0, latencyMs: 0 };
  return {
    ok: true,
    protocol: first.type,
    model: config.model,
    latencyMs: results.reduce((sum, item) => sum + item.latencyMs, 0),
    status: first.status,
    ...(testAudio?.tooLarge
      ? {
          audioBytes: testAudio.audioBytes,
          audioError: { code: 'tts_test_audio_too_large' },
        }
      : testAudio
        ? {
            audio: testAudio.audio,
            audioContentType: testAudio.audioContentType,
            audioBytes: testAudio.audioBytes,
          }
        : {}),
    results,
  };
}
export async function testAiUpstream({
  resource,
  ai,
  apiKey,
  signal,
  resolveKey,
  fetchImpl,
  endpointTimeoutMs = 0,
  deadlineAt = 0,
  now = Date.now,
}: A11) {
  const config = ai || resource?.ai;
  if (!config?.baseUrl || !config?.model) {
    throw new HttpError(400, '请先填写接口地址和模型名称');
  }
  const key = await resolveTestKey(resource, config, apiKey, resolveKey);
  const modelType = testModelType(config);
  if (modelType === 'video') {
    throw new HttpError(400, '视频类型暂不支持连接测试；请用 /v1/videos 创建任务验证');
  }
  const endpoints = testEndpoints(config, modelType);
  const results: R[] = [];
  // 仅管理员 TTS 测试：保存首个端点的本次音频，供 test 响应直接试听，不二次合成。
  let testAudio: T | null = null;
  for (const endpoint of endpoints) {
    // 总 deadline：端点之间不再启动新请求；超时固定 504（调用方映射为固定文案）。
    if (deadlineAt && now() >= deadlineAt) {
      throw new HttpError(504, '上游服务超时', { code: 'timeout' });
    }
    const audio = await runEndpointTest({
      config,
      key,
      signal,
      endpoint,
      modelType,
      results,
      fetchImpl,
      endpointTimeoutMs,
    });
    if (audio) testAudio = audio;
  }
  return buildTestResult(config, results, testAudio);
}
const KEY_TEST_MODEL_TYPES = new Set([
  'chat',
  'embedding',
  'rerank',
  'tts',
  'asr',
  'image',
  'moderation',
]);
function keyTestModelRows(config: C) {
  return aiModelRows(config).filter(
    (row) => row.enabled && KEY_TEST_MODEL_TYPES.has(row.effectiveType),
  );
}
function pickKeyTestRow(config: C, modelRowId: unknown): Picked {
  const rows = keyTestModelRows(config);
  if (!rows.length) return { error: '没有可测试的模型行' };
  if (modelRowId === undefined || modelRowId === null || modelRowId === '') {
    return { row: rows[0] };
  }
  const index = Number(modelRowId);
  const row = rows.find((item) => Number(item.index) === index);
  if (!row) return { error: '模型行不可测试' };
  return { row };
}
/** 单密钥测试失败归类：只返回状态码/固定类别，不带上游文案、地址或响应体。 */
function classifyKeyTestError(err: unknown) {
  if (err instanceof AiUpstreamError) {
    if (err.status === 504) return { status: 0, errorKind: 'timeout' };
    if (Number(err.upstreamStatus) >= 400) {
      const status = Number(err.upstreamStatus);
      return { status, errorKind: status < 500 ? 'http_4xx' : 'http_5xx' };
    }
    if (err.retryable === false) return { status: 0, errorKind: 'invalid_response' };
    return { status: 0, errorKind: 'network' };
  }
  return { status: 0, errorKind: 'network' };
}
async function runKeyTestProbe({
  config,
  key,
  signal,
  endpoint,
  semantic,
  modelType,
  label,
  timeoutMs,
  fetchImpl = null,
}: A14) {
  const chatSemantic = assertEndpointMatchesModelType(semantic, label, modelType);
  if (chatSemantic) {
    const response = await probeChatEndpoint({
      config,
      key,
      signal,
      endpoint,
      semantic,
      timeoutMs,
      fetchImpl,
    });
    return response.status;
  }
  const probe = await probeNonChatEndpoint({
    config,
    key,
    signal,
    endpoint,
    semantic,
    timeoutMs: Math.min(timeoutMs as number, NONCHAT_TIMEOUTS[semantic] || TEST_TIMEOUT_MS),
    label,
    includeAudio: false,
    fetchImpl,
  });
  return probe.responseStatus || probe.response.status;
}
/** 用指定的一把密钥发一次最小请求（单密钥「测试」，01 §3.4.4 / R13）：不遍历端点、不重试、不回退其他密钥；config 必须是该资源已保存的配置。 */
export async function testAiUpstreamKey({
  config,
  apiKey,
  modelRowId,
  signal,
  timeoutMs = TEST_TIMEOUT_MS,
  fetchImpl = null,
}: A13) {
  if (!config?.baseUrl || !config?.model) {
    throw new HttpError(400, '请先填写接口地址和模型名称');
  }
  if (normalizeAiAuthMode(config.auth) === 'none') {
    throw new HttpError(400, '上游不需要鉴权，无需测试密钥', {
      code: 'upstream_key_unavailable',
    });
  }
  const picked = pickKeyTestRow(config, modelRowId);
  const pickedError = (picked as { error?: string }).error;
  if (pickedError) throw new HttpError(400, pickedError, { code: 'model_row_unavailable' });
  const row = (picked as { row: AiModelRow }).row;
  const modelType = row.effectiveType;
  const testConfig = { ...config, model: row.model, endpoints: row.effectiveEndpoints };
  const endpoint = testEndpoints(testConfig, modelType)[0];
  if (!endpoint) {
    throw new HttpError(400, '没有可用的测试端点', { code: 'model_row_unavailable' });
  }
  const label = aiEndpointInfo(endpoint.type)?.label || endpoint.type;
  const started = Date.now();
  try {
    const semantic = aiEndpointSemantic(endpoint);
    if (!semantic) {
      throw new HttpError(400, `端点「${label}」无法判断协议`);
    }
    const status = await runKeyTestProbe({
      config: testConfig,
      key: apiKey as string | undefined,
      signal,
      endpoint,
      semantic,
      modelType,
      label,
      timeoutMs,
      fetchImpl,
    });
    return {
      ok: true,
      status: Number(status) || 200,
      latencyMs: Date.now() - started,
      errorKind: '',
    };
  } catch (err) {
    if (err instanceof HttpError) throw err;
    return {
      ok: false,
      ...classifyKeyTestError(err),
      latencyMs: Date.now() - started,
    };
  }
}
export { buildSilentWav } from './internal/test-probes.js';
export {} from './internal/test-probes.js';
