import { HttpError } from '../../../../infra/errors.js';
import { AiUpstreamError } from '../../errors.js';
import {
  TTS_CONTROL_RE,
  TTS_DEFAULT_FORMAT,
  TTS_DEFAULT_SAMPLE_RATE,
  TTS_DEFAULT_VOICE,
  TTS_FORMAT_CONTENT_TYPES,
  TTS_MAX_INPUT_CODEPOINTS,
  TTS_OPENAI_VOICE_MAP,
  TTS_V3_RESOURCE_2,
} from '../../constants.js';
import {
  TTS_V1_FORMAT_MAP,
  countUnicodeCodePoints,
  isVolcV1Voice,
  resolveTtsProvider,
  ttsAzureApiVersion,
  ttsConfigError,
  ttsRequestFormat,
  ttsRequestSpeed,
  ttsResourceId,
  ttsResourceSampleRate,
  ttsResourceText,
  ttsTypeConfig,
  ttsV3AuthMode,
  ttsV3Protocol,
  ttsVolcCluster,
} from './config.js';

/** 入站 TTS body 的读取视图；字段来自客户端 JSON，逐项 typeof 守卫。 */
interface TtsRequestBodyView {
  input?: unknown;
  voice?: unknown;
  response_format?: unknown;
  speed?: unknown;
  model?: unknown;
}

/** 资源/有效 ai 的读取视图。 */
interface TtsAiView {
  model?: unknown;
}

/** provider 相关音色/资源映射的入参。 */
interface TtsVoiceArgs {
  provider: string;
  config: Record<string, unknown>;
  requestedVoice: string;
  defaultVoice: string;
}

/** 音色映射表按字符串键读取；调用前已由 Object.hasOwn 判定自有键。 */
const TTS_OPENAI_VOICES = TTS_OPENAI_VOICE_MAP as Record<string, string>;
const TTS_CONTENT_TYPES = TTS_FORMAT_CONTENT_TYPES as Record<string, string>;
const TTS_V1_FORMATS = TTS_V1_FORMAT_MAP as Record<string, string>;

export function ttsContentType(format: unknown) {
  return TTS_CONTENT_TYPES[format as string] || 'audio/mpeg';
}

/** 入站 format → 网关返回的 content-type（v1/v3 有实际编码映射）。 */
export function ttsContentTypeForProvider(provider: string, format: string) {
  if (provider === 'volcengine-v1') {
    return ttsContentType(TTS_V1_FORMATS[format] || 'mp3');
  }
  if (provider === 'volcengine-v3') {
    return ttsContentType(format === 'opus' ? 'ogg_opus' : format);
  }
  return ttsContentType(format);
}

function resolveTtsInput(body: unknown) {
  const view = body as TtsRequestBodyView | null | undefined;
  const rawInput = view?.input;
  if (typeof rawInput !== 'string' || !rawInput.trim()) {
    throw new HttpError(400, 'input 必须是非空字符串');
  }
  const characters = countUnicodeCodePoints(rawInput);
  // 所有 provider 统一 300 Unicode 码点；空/纯空白也是 400，且都在触达上游之前。
  if (characters > TTS_MAX_INPUT_CODEPOINTS) {
    throw new HttpError(
      400,
      `输入文本不能超过 ${TTS_MAX_INPUT_CODEPOINTS} 个 Unicode 码点，请分段后再试`,
    );
  }
  return { text: rawInput, characters };
}

function resolveRequestedTtsVoice(body: unknown) {
  const view = body as TtsRequestBodyView | null | undefined;
  if (view?.voice === undefined || view?.voice === null) return '';
  if (typeof view.voice !== 'string') {
    throw new HttpError(400, 'voice 必须是字符串');
  }
  const requestedVoice = view.voice.trim();
  if (
    requestedVoice &&
    (Array.from(requestedVoice).length > 128 || TTS_CONTROL_RE.test(requestedVoice))
  ) {
    throw new HttpError(400, 'voice 音色不合法：不能超过 128 个字符或包含控制字符');
  }
  return requestedVoice;
}

/** provider 相关的音色/资源映射；旧 speaker / voices 字段彻底不再读取。 */
function resolveTtsVoice({ provider, config, requestedVoice, defaultVoice }: TtsVoiceArgs) {
  let voice: string = requestedVoice || defaultVoice;
  let resourceId = '';
  let authMode = '';
  let protocol = '';
  let cluster = '';
  let apiVersion = '';
  if (provider === 'volcengine-v1') {
    // 原型链查找会让 constructor/__proto__ 等音色取到非字符串；只认自有键。
    voice = Object.hasOwn(TTS_OPENAI_VOICE_MAP, voice) ? TTS_OPENAI_VOICES[voice] : voice;
    cluster = ttsVolcCluster(config);
  } else if (provider === 'volcengine-v3') {
    resourceId = ttsResourceId(config);
    authMode = ttsV3AuthMode(config);
    protocol = ttsV3Protocol(config);
    if (Object.hasOwn(TTS_OPENAI_VOICE_MAP, voice)) {
      const v2Resource = TTS_V3_RESOURCE_2.has(resourceId) || !/1\.0/i.test(resourceId);
      if (TTS_V3_RESOURCE_2.has(resourceId)) {
        const fallback = defaultVoice || TTS_DEFAULT_VOICE;
        if (isVolcV1Voice(fallback)) {
          throw ttsConfigError(
            '默认音色是 1.0 音色，与 seed-tts-2.0 资源不匹配；请配置 2.0 音色（例如 zh_female_xiaohe_uranus_bigtts）',
          );
        }
        voice = fallback;
      } else if (v2Resource) {
        // 未知 resource：不把 1.0 别名映射成 mars 音色，回退到默认/小何 2.0。
        voice = defaultVoice || TTS_DEFAULT_VOICE;
      } else {
        voice = TTS_OPENAI_VOICES[voice];
      }
    }
    if (!voice) voice = TTS_DEFAULT_VOICE;
  } else if (provider === 'azure') {
    apiVersion = ttsAzureApiVersion(config);
  }
  if (!voice) {
    throw new HttpError(
      400,
      '未指定 voice，且资源未配置默认音色；请在请求中传入 voice 或配置 defaultVoice',
    );
  }
  return { voice, resourceId, authMode, protocol, cluster, apiVersion };
}

function resolveTtsModel(ai: unknown, body: unknown, provider: string) {
  void body;
  // 上游模型名只取命中行的 model（由 aiWithRowOverrides 注入），不再回退客户端 model。
  const view = ai as TtsAiView | null | undefined;
  const model = String(view?.model || '').trim();
  if ((provider === 'azure' || provider === 'minimax') && !model) {
    throw new HttpError(
      400,
      provider === 'azure'
        ? 'model 不能为空（Azure deployment 名称）'
        : 'model 不能为空（MiniMax 需要模型名）',
    );
  }
  return model;
}

/**
 * 解析统一入站参数并做 provider 相关校验。
 * effectiveAi 为命中条目的有效视图（上游映射名/行级 typeConfig），缺省用资源级配置。
 * 客户端参数错误抛 HttpError(400)；资源配置错误抛 HttpError(502)；两者都不触达上游。
 */
export function resolveTtsRequest(resource: unknown, body: unknown, effectiveAi: unknown = null) {
  const resourceView = resource as { ai?: unknown } | null | undefined;
  const ai =
    effectiveAi && typeof effectiveAi === 'object'
      ? effectiveAi
      : resourceView?.ai && typeof resourceView.ai === 'object'
        ? resourceView.ai
        : {};
  const config = ttsTypeConfig(ai);
  const provider = resolveTtsProvider(ai);

  const { text, characters } = resolveTtsInput(body);
  const requestedVoice = resolveRequestedTtsVoice(body);
  const defaultVoice = ttsResourceText(config, 'defaultVoice');
  const format = ttsRequestFormat(provider, config, body);
  const speed = ttsRequestSpeed(provider, body);
  const voiceInfo = resolveTtsVoice({ provider, config, requestedVoice, defaultVoice });
  const model = resolveTtsModel(ai, body, provider);

  const effectiveFormat = format || TTS_DEFAULT_FORMAT;
  return {
    provider,
    text,
    characters,
    voice: voiceInfo.voice,
    format: effectiveFormat,
    contentType: ttsContentTypeForProvider(provider, effectiveFormat),
    sampleRate:
      provider === 'volcengine-v1' || provider === 'volcengine-v3' || provider === 'minimax'
        ? ttsResourceSampleRate(config)
        : TTS_DEFAULT_SAMPLE_RATE,
    resourceId: voiceInfo.resourceId,
    authMode: voiceInfo.authMode,
    protocol: voiceInfo.protocol,
    cluster: voiceInfo.cluster,
    apiVersion: voiceInfo.apiVersion,
    speed,
    model,
  };
}

/** 严格 base64 解码；非法输入直接 502，避免静默截断音频。 */
export function decodeTtsBase64(value: unknown, label: unknown = 'TTS 上游') {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) {
    throw new AiUpstreamError(`${label} 返回了非法的音频数据`, {
      status: 502,
      retryable: true,
      ttsAudioFailure: 'invalid',
    });
  }
  const noPadding = text.replace(/=+$/, '');
  if (noPadding.length % 4 === 1) {
    throw new AiUpstreamError(`${label} 返回了非法的音频数据`, {
      status: 502,
      retryable: true,
      ttsAudioFailure: 'invalid',
    });
  }
  const buffer = Buffer.from(noPadding, 'base64');
  if (buffer.toString('base64').replace(/=+$/, '') !== noPadding) {
    throw new AiUpstreamError(`${label} 返回了非法的音频数据`, {
      status: 502,
      retryable: true,
      ttsAudioFailure: 'invalid',
    });
  }
  return buffer;
}

export { buildTtsUpstreamRequest } from './build-request.js';
