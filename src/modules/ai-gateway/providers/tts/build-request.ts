import { randomUUID } from 'node:crypto';
import { normalizeAiAuthMode } from '../../../../shared/ai/protocol/index.js';
import { TTS_CONTROL_RE } from '../../constants.js';
import { TTS_V1_FORMAT_MAP, ttsConfigError } from './config.js';

/**
 * 适配型 provider（v1/v3/minimax）的上游状态映射（01-requirements §9.3）：
 * 401/403/404/405/415 统一 502，413/422 视为入参问题 400，其余 4xx 保留。
 */
const TTS_ADAPTER_STATUS_MAP = {
  401: 502,
  403: 502,
  404: 502,
  405: 502,
  413: 400,
  415: 502,
  422: 400,
};

interface TtsAuthAi {
  auth?: unknown;
}

interface TtsAuthKeyOptions {
  required?: boolean;
  label?: string;
}

interface TtsResolvedRequest {
  provider: string;
  text: string;
  voice: string;
  format: string;
  sampleRate: number;
  resourceId: string;
  authMode: string;
  cluster: string;
  apiVersion: string;
  speed?: number;
  model: string;
}

interface TtsUpstreamRequest {
  body: string;
  contentType: string;
  headers: Record<string, string> | null;
  authorization: boolean;
  endpointPath?: string;
  authFailureHint?: string;
  statusMap?: Record<number, number>;
}

interface VolcV1Audio {
  voice_type: string;
  encoding: string;
  rate: number;
  speed_ratio?: number;
}

interface VolcV3AudioParams {
  format: string;
  sample_rate: number;
  speech_rate?: number;
}

function ttsAuthKey(
  ai: TtsAuthAi | null | undefined,
  apiKey: unknown,
  { required = false, label = 'API Key' }: TtsAuthKeyOptions = {},
): string {
  if (normalizeAiAuthMode(ai?.auth) === 'none') {
    if (required) throw ttsConfigError(`${label} 不支持 auth=none，请填写 appid|access_token`);
    return '';
  }
  const key = String(apiKey || '').trim();
  if (!key) throw ttsConfigError(`缺少 ${label}`);
  if (key.length > 4096 || TTS_CONTROL_RE.test(key)) {
    throw ttsConfigError(`${label} 含非法字符`);
  }
  return key;
}

function splitTtsCompositeKey(key: unknown, label: string): { appid: string; token: string } {
  const parts = String(key || '').split('|');
  if (parts.length !== 2 || !parts[0].trim() || !parts[1].trim()) {
    throw ttsConfigError(`${label} 必须为 appid|access_token 两段`);
  }
  const appid = parts[0].trim();
  const token = parts[1].trim();
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(appid) || token.length > 2048 || !/^[^\s|]+$/.test(token)) {
    throw ttsConfigError(`${label} 格式不正确，必须为 appid|access_token`);
  }
  return { appid, token };
}

function buildOpenAiTtsRequest(
  request: Record<string, unknown>,
  resolved: TtsResolvedRequest,
): TtsUpstreamRequest {
  const out: Record<string, unknown> = { ...request, model: resolved.model || request.model };
  // 缺 voice / response_format 时补资源默认值；显式请求值保持不变。
  if (!(typeof out.voice === 'string' && out.voice.trim()) && resolved.voice) {
    out.voice = resolved.voice;
  }
  if (
    out.response_format === undefined ||
    out.response_format === null ||
    String(out.response_format).trim() === ''
  ) {
    out.response_format = resolved.format;
  }
  return {
    body: JSON.stringify(out),
    contentType: 'application/json',
    headers: null,
    authorization: true,
  };
}

function buildAzureTtsRequest(
  request: Record<string, unknown>,
  resolved: TtsResolvedRequest,
  ai: TtsAuthAi | null | undefined,
  apiKey: unknown,
): TtsUpstreamRequest {
  const rest = { ...request };
  delete rest.model;
  rest.voice = resolved.voice;
  rest.response_format = resolved.format;
  const key = ttsAuthKey(ai, apiKey, { label: 'API Key' });
  const endpointPath =
    `/openai/deployments/${encodeURIComponent(resolved.model)}/audio/speech` +
    `?api-version=${encodeURIComponent(resolved.apiVersion)}`;
  return {
    body: JSON.stringify(rest),
    contentType: 'application/json',
    headers: key ? { 'api-key': key } : null,
    authorization: false,
    endpointPath,
  };
}

function buildVolcV1TtsRequest(
  resolved: TtsResolvedRequest,
  ai: TtsAuthAi | null | undefined,
  apiKey: unknown,
): TtsUpstreamRequest {
  const key = ttsAuthKey(ai, apiKey, {
    required: true,
    label: '火山 v1 Key',
  });
  const { appid, token } = splitTtsCompositeKey(key, '火山 v1 Key');
  const formatMap: Record<string, string> = TTS_V1_FORMAT_MAP;
  const encoding = formatMap[resolved.format] || 'mp3';
  const audio: VolcV1Audio = {
    voice_type: resolved.voice,
    encoding,
    rate: resolved.sampleRate,
  };
  if (resolved.speed !== undefined) audio.speed_ratio = resolved.speed;
  return {
    body: JSON.stringify({
      app: { appid, token, cluster: resolved.cluster },
      user: { uid: 'subdeck' },
      audio,
      request: {
        reqid: randomUUID(),
        text: resolved.text,
        operation: 'query',
      },
    }),
    contentType: 'application/json',
    headers: { authorization: `Bearer;${token}` },
    authorization: false,
    authFailureHint: '上游鉴权失败，请检查资源 Key 与 cluster',
    statusMap: TTS_ADAPTER_STATUS_MAP,
  };
}

function buildVolcV3Headers(resolved: TtsResolvedRequest, key: string): Record<string, string> {
  const headers: Record<string, string> = {
    'x-api-resource-id': resolved.resourceId,
    'x-api-request-id': randomUUID(),
  };
  if (resolved.authMode === 'legacy') {
    const { appid, token } = splitTtsCompositeKey(key, '火山 v3 legacy Key');
    headers['x-api-app-id'] = appid;
    headers['x-api-access-key'] = token;
  } else {
    // new-console 只接受单个 X-Api-Key；两段 Key 必须显式切 legacy，不做取第二段兼容。
    if (key.includes('|')) {
      throw ttsConfigError(
        'v3 新版控制台鉴权只接受单个 X-Api-Key；两段 Key 请把鉴权模式切到 legacy',
      );
    }
    headers['x-api-key'] = key;
  }
  return headers;
}

function buildVolcV3AudioParams(resolved: TtsResolvedRequest): VolcV3AudioParams {
  const format = resolved.format === 'opus' ? 'ogg_opus' : resolved.format;
  const audioParams: VolcV3AudioParams = {
    format,
    sample_rate: resolved.sampleRate,
  };
  if (resolved.speed !== undefined) {
    audioParams.speech_rate = Math.min(100, Math.max(-50, Math.round((resolved.speed - 1) * 100)));
  }
  return audioParams;
}

function buildVolcV3TtsRequest(
  resolved: TtsResolvedRequest,
  ai: TtsAuthAi | null | undefined,
  apiKey: unknown,
): TtsUpstreamRequest {
  const key = ttsAuthKey(ai, apiKey, {
    required: true,
    label: '火山 v3 Key',
  });
  const headers = buildVolcV3Headers(resolved, key);
  return {
    body: JSON.stringify({
      user: { uid: 'subdeck' },
      req_params: {
        text: resolved.text,
        speaker: resolved.voice,
        audio_params: buildVolcV3AudioParams(resolved),
      },
    }),
    contentType: 'application/json',
    headers,
    authorization: false,
    authFailureHint: '上游鉴权失败，请检查资源 Key、authMode 与 Resource ID',
    statusMap: TTS_ADAPTER_STATUS_MAP,
  };
}

function buildMinimaxTtsRequest(
  resolved: TtsResolvedRequest,
  ai: TtsAuthAi | null | undefined,
  apiKey: unknown,
): TtsUpstreamRequest {
  const key = ttsAuthKey(ai, apiKey, { label: 'MiniMax API Key' });
  return {
    body: JSON.stringify({
      model: resolved.model,
      text: resolved.text,
      stream: false,
      voice_setting: {
        voice_id: resolved.voice,
        speed: resolved.speed === undefined ? 1 : resolved.speed,
        vol: 1,
        pitch: 0,
      },
      audio_setting: {
        format: resolved.format,
        sample_rate: resolved.sampleRate,
        channel: 1,
      },
    }),
    contentType: 'application/json',
    headers: null,
    authorization: Boolean(key),
    authFailureHint: '上游鉴权失败，请检查 MiniMax API Key',
    statusMap: TTS_ADAPTER_STATUS_MAP,
  };
}

/**
 * 按 provider 构造上游请求。OpenAI 入站字段只对 openai/azure 透传；
 * 适配型 provider 只发送各自协议字段，避免 model/voice 等字段泄漏。
 */
export function buildTtsUpstreamRequest({
  ai,
  body,
  resolved,
  apiKey,
}: {
  ai: TtsAuthAi | null | undefined;
  body: unknown;
  resolved: TtsResolvedRequest;
  apiKey: unknown;
}): TtsUpstreamRequest {
  const request: Record<string, unknown> =
    body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  switch (resolved.provider) {
    case 'openai':
      return buildOpenAiTtsRequest(request, resolved);
    case 'azure':
      return buildAzureTtsRequest(request, resolved, ai, apiKey);
    case 'volcengine-v1':
      return buildVolcV1TtsRequest(resolved, ai, apiKey);
    case 'volcengine-v3':
      return buildVolcV3TtsRequest(resolved, ai, apiKey);
    case 'minimax':
      return buildMinimaxTtsRequest(resolved, ai, apiKey);
    default:
      throw ttsConfigError(`未知的上游供应商「${String(resolved.provider).slice(0, 32)}」`);
  }
}
