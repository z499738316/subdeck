import {
  aiEndpointInfo,
  aiEndpointSemantic,
  aiModelTypeInfo,
  defaultAiEndpoints,
  inferAiModelType,
  normalizeAiAuthMode,
  normalizeAiModelType,
} from '../../shared/ai/protocol/index.js';
import {
  buildTtsUpstreamRequest,
  collectTtsProviderResponse,
  resolveTtsProvider,
  resolveTtsRequest,
} from './providers/tts/index.js';
import { decryptSecret } from '../../infra/crypto.js';
import { findResourceRowById } from '../../db.js';
import { HttpError } from '../../errors.js';
import {
  TEST_TIMEOUT_MS,
  TTS_FORMAT_CONTENT_TYPES,
  TTS_TEST_AUDIO_MAX_BYTES,
  TTS_TEST_AUDIO_TEXT,
} from './constants.js';
import { AiUpstreamError } from './errors.js';
import {
  fetchAiUpstream,
  fetchAiUpstreamRaw,
  readResponseText,
  sanitizeUpstreamError,
  upstreamRedactValues,
  upstreamSecretCandidates,
} from './http.js';
import {
  NONCHAT_TEST_TIMEOUTS,
  TTS_TEST_AUDIO_FAILURE_CODES,
  testEndpointBody,
  typedProbe,
  validateTestResponse,
  validateTypedProbe,
} from './internal/test-probes.js';
import { endpointWire } from './routing/candidates.js';

const CHAT_SEMANTICS = ['openai', 'anthropic', 'openai-response', 'openai-response-compact'];

const TTS_V1_FORMAT_MAP = {
  mp3: 'mp3',
  opus: 'ogg_opus',
  aac: 'mp3',
  flac: 'mp3',
  wav: 'wav',
  pcm: 'pcm',
};

function ttsContentType(format) {
  return TTS_FORMAT_CONTENT_TYPES[format] || 'audio/mpeg';
}

/** 入站 format → 网关返回的 content-type（v1/v3 有实际编码映射）。 */
function ttsContentTypeForProvider(provider, format) {
  if (provider === 'volcengine-v1') {
    return ttsContentType(TTS_V1_FORMAT_MAP[format] || 'mp3');
  }
  if (provider === 'volcengine-v3') {
    return ttsContentType(format === 'opus' ? 'ogg_opus' : format);
  }
  return ttsContentType(format);
}

async function resolveTestKey(resource, config, apiKey) {
  let key = String(apiKey || '');
  if (!key && normalizeAiAuthMode(config.auth) !== 'none') {
    if (!resource?.id) throw new HttpError(400, '请填写 API Key');
    const row = findResourceRowById(resource.id);
    if (!row?.ai_key) throw new HttpError(400, '请填写 API Key');
    try {
      key = decryptSecret(row.ai_key);
    } catch {
      throw new HttpError(500, '已保存的 API Key 无法解密，请重新填写');
    }
  }
  return key;
}

function testModelType(config) {
  return config.modelType ? normalizeAiModelType(config.modelType) : inferAiModelType(config);
}

function testEndpoints(config) {
  return Array.isArray(config.endpoints) && config.endpoints.length
    ? config.endpoints
    : defaultAiEndpoints(config.protocol);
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

async function probeChatEndpoint({ config, key, signal, endpoint, semantic }) {
  const response = await fetchAiUpstream({
    ai: config,
    apiKey: key,
    body: testEndpointBody(semantic, config.model),
    stream: false,
    clientHeaders: {},
    signal,
    timeoutMs: TEST_TIMEOUT_MS,
    endpointPath: endpoint.path,
    method: endpoint.method,
    wire: endpointWire(endpoint),
  });
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  const text = await readResponseText(response, undefined, { timeoutMs: TEST_TIMEOUT_MS });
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

async function probeSpeechEndpoint({ config, key, signal, endpoint, timeoutMs, includeAudio }) {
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

async function probeTypedEndpoint({ config, key, signal, endpoint, semantic, timeoutMs, label }) {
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

async function runEndpointTest({ config, key, signal, endpoint, modelType, results }) {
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
      const response = await probeChatEndpoint({ config, key, signal, endpoint, semantic });
      recordEndpointSuccess(results, endpoint, started, response.status, 0);
      return null;
    }
    const timeoutMs = NONCHAT_TEST_TIMEOUTS[semantic] || TEST_TIMEOUT_MS;
    const probe = await probeNonChatEndpoint({
      config,
      key,
      signal,
      endpoint,
      semantic,
      timeoutMs,
      label,
      includeAudio: modelType === 'tts' && results.length === 0,
    });
    recordEndpointSuccess(
      results,
      endpoint,
      started,
      probe.responseStatus || probe.response.status,
      probe.audioBytes,
    );
    return probe.testAudio;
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

export async function testAiUpstream({ resource, ai, apiKey, signal }) {
  const config = ai || resource?.ai;
  if (!config?.baseUrl || !config?.model) {
    throw new HttpError(400, '请先填写接口地址和模型名称');
  }
  const key = await resolveTestKey(resource, config, apiKey);
  const modelType = testModelType(config);
  if (modelType === 'video') {
    throw new HttpError(400, '视频类型暂不支持连接测试；请用 /v1/videos 创建任务验证');
  }

  const endpoints = testEndpoints(config);
  const results = [];
  // 仅管理员 TTS 测试：保存首个端点的本次音频，供 test 响应直接试听，不二次合成。
  let testAudio = null;
  for (const endpoint of endpoints) {
    const audio = await runEndpointTest({ config, key, signal, endpoint, modelType, results });
    if (audio) testAudio = audio;
  }
  return buildTestResult(config, results, testAudio);
}

export { buildSilentWav } from './internal/test-probes.js';
export {
  buildTranscriptionProbe,
  testEndpointBody,
  typedProbe,
  validateTestResponse,
  validateTypedProbe,
} from './internal/test-probes.js';
