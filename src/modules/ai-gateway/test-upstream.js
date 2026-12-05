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

const CHAT_SEMANTICS = ['openai', 'anthropic', 'openai-response', 'openai-response-compact'];

/** 端点对应上游协议（与原 routing/candidates 的 endpointWire 同语义）。 */
function endpointWire(endpoint) {
  return aiEndpointSemantic(endpoint) === 'anthropic' ? 'anthropic' : 'openai';
}

/** 测试密钥：提交的 apiKey 优先，否则第一个启用密钥；auth=none 不发送。 */
function resolveTestKey(resource, config, apiKey, resolveKey) {
  const submitted = String(apiKey || '');
  if (submitted || normalizeAiAuthMode(config.auth) === 'none') return submitted;
  if (!resource?.id || typeof resolveKey !== 'function') {
    throw new HttpError(400, '请先新增并启用一个密钥，或选择「上游不需要鉴权」');
  }
  const entry = resolveKey(resource.id);
  if (!entry) {
    throw new HttpError(400, '请先新增并启用一个密钥，或选择「上游不需要鉴权」');
  }
  return entry.key;
}

function testModelType(config) {
  return config.modelType ? normalizeAiModelType(config.modelType) : inferAiModelType(config);
}

/** 端点可选：未配置时按行有效类型+资源 protocol 派生默认端点（与网关/保存回退一致）。 */
function testEndpoints(config, modelType) {
  return Array.isArray(config.endpoints) && config.endpoints.length
    ? config.endpoints
    : defaultAiEndpointsForModelType(modelType, config.protocol);
}

function assertEndpointMatchesModelType(semantic, label, modelType) {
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
}) {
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

function buildSpeechProbe(config, key) {
  const provider = resolveTtsProvider(config);
  // 固定试听短句；不接受自定义文本，也不额外指定 voice（沿用 defaultVoice/§7 回退）。
  const probeBody = {
    model: config.model,
    input: TTS_TEST_AUDIO_TEXT,
    response_format: 'mp3',
  };
  if (provider === 'openai' || provider === 'azure') {
    // 连接测试只需要打通上游；未配置默认音色时用 OpenAI 通用音色探测。
    const configVoice =
      typeof config.typeConfig?.defaultVoice === 'string'
        ? config.typeConfig.defaultVoice.trim()
        : '';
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

function buildSpeechTestAudio(collected, resolved, includeAudio) {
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
}) {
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
    statusMap: prepared.statusMap || null,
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
}) {
  const probe = typedProbe(semantic, config.model, config.typeConfig);
  if (!probe) {
    throw new HttpError(400, `端点「${label}」暂不支持类型化连接测试`);
  }
  const response = await fetchAiUpstreamRaw({
    ai: config,
    apiKey: key,
    body: probe.body,
    contentType: probe.contentType,
    signal,
    timeoutMs,
    endpointPath: endpoint.path,
    method: endpoint.method || 'POST',
    accept: 'application/json',
    headers: probe.headers || null,
    authorization: probe.authorization !== false,
    authFailureHint: probe.authFailureHint || '',
    badGatewayStatuses: probe.badGatewayStatuses || null,
    fetchImpl,
  });
  const responseStatus = response.status;
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  const text = await readResponseText(response, undefined, { timeoutMs });
  validateTypedProbe(semantic, text);
  return { response, responseStatus, contentType, audioBytes: 0, testAudio: null };
}

function probeNonChatEndpoint(context) {
  if (context.semantic === 'audio-speech') return probeSpeechEndpoint(context);
  return probeTypedEndpoint(context);
}

function recordEndpointSuccess(results, endpoint, started, status, audioBytes) {
  results.push({
    type: endpoint.type,
    ok: true,
    latencyMs: Date.now() - started,
    status,
    ...(audioBytes > 0 ? { audioBytes } : {}),
  });
}

function buildEndpointTestError(err, { label, key, config, semantic }) {
  if (err instanceof HttpError) return err;
  const status = err instanceof AiUpstreamError && err.status === 504 ? 504 : 502;
  const detail = err instanceof AiUpstreamError && err.detail ? err.detail : err.message;
  // 空音频/解码失败只在管理员测试路径转成固定 code；公开 /cc 仍只用通用错误形态。
  const audioFailureCode =
    semantic === 'audio-speech' && err instanceof AiUpstreamError && err.ttsAudioFailure
      ? TTS_TEST_AUDIO_FAILURE_CODES[err.ttsAudioFailure]
      : '';
  // 组合 Key 的两段都要脱敏；连接测试同样不能把上游地址/主机带进管理端文案。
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
function capEndpointTimeout(defaultMs, override) {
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
}) {
  const timeoutMs = capEndpointTimeout(
    NONCHAT_TEST_TIMEOUTS[semantic] || TEST_TIMEOUT_MS,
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
}) {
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

function buildTestResult(config, results, testAudio) {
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
}) {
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
  const results = [];
  // 仅管理员 TTS 测试：保存首个端点的本次音频，供 test 响应直接试听，不二次合成。
  let testAudio = null;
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

function keyTestModelRows(config) {
  return aiModelRows(config).filter(
    (row) => row.enabled && KEY_TEST_MODEL_TYPES.has(row.effectiveType),
  );
}

function pickKeyTestRow(config, modelRowId) {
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
function classifyKeyTestError(err) {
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
}) {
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
    timeoutMs: Math.min(timeoutMs, NONCHAT_TEST_TIMEOUTS[semantic] || TEST_TIMEOUT_MS),
    label,
    includeAudio: false,
    fetchImpl,
  });
  return probe.responseStatus || probe.response.status;
}

/**
 * 用指定的一把密钥发一次最小请求（单密钥「测试」，01 §3.4.4 / R13）。
 * 不遍历端点、不重试、不回退其他密钥；config 必须是该资源已保存的配置。
 */
export async function testAiUpstreamKey({
  config,
  apiKey,
  modelRowId,
  signal,
  timeoutMs = TEST_TIMEOUT_MS,
  fetchImpl = null,
}) {
  if (!config?.baseUrl || !config?.model) {
    throw new HttpError(400, '请先填写接口地址和模型名称');
  }
  if (normalizeAiAuthMode(config.auth) === 'none') {
    throw new HttpError(400, '上游不需要鉴权，无需测试密钥', {
      code: 'upstream_key_unavailable',
    });
  }
  const picked = pickKeyTestRow(config, modelRowId);
  if (picked.error) throw new HttpError(400, picked.error, { code: 'model_row_unavailable' });
  const row = picked.row;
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
      key: apiKey,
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
