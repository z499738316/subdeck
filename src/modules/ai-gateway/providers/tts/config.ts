import { HttpError } from '../../../../infra/errors.js';
import {
  TTS_CONTROL_RE,
  TTS_DEFAULT_AUTH_MODE,
  TTS_DEFAULT_AZURE_API_VERSION,
  TTS_DEFAULT_CLUSTER,
  TTS_DEFAULT_FORMAT,
  TTS_DEFAULT_PROTOCOL,
  TTS_DEFAULT_RESOURCE_ID,
  TTS_DEFAULT_SAMPLE_RATE,
  TTS_FORMATS_BY_PROVIDER,
  TTS_PROVIDER_SET,
  TTS_SAMPLE_RATES,
} from '../../constants.js';

/** 入站 format → 上游 v1 编码（TTS 请求构造与 content-type 判定共用单副本，D9）。 */
export const TTS_V1_FORMAT_MAP = {
  mp3: 'mp3',
  opus: 'ogg_opus',
  aac: 'mp3',
  flac: 'mp3',
  wav: 'wav',
  pcm: 'pcm',
};

/** typeConfig 读取视图：JSON 对象，字段保持 unknown，逐项守卫。 */
type TtsTypeConfig = Record<string, unknown>;

/** TTS 管理端点入站 body 的读取视图。 */
interface TtsBodyView {
  response_format?: unknown;
  speed?: unknown;
}

/** 资源视图：只读取 ai.typeConfig。 */
interface TtsAiView {
  typeConfig?: unknown;
}

/** provider 格式矩阵按字符串键读取；未知键在运行期同 base 为 undefined。 */
function formatsOf(provider: string) {
  // 边界：provider 已由 resolveTtsProvider 的 TTS_PROVIDER_SET 校验；表索引只做类型描述。
  return (TTS_FORMATS_BY_PROVIDER as Record<string, string[]>)[provider];
}

export function countUnicodeCodePoints(value: unknown) {
  return [...String(value ?? '')].length;
}

/** TTS 资源配置错误：上游 0 次，返回 502 且不暴露内部凭据。 */
export function ttsConfigError(message: unknown) {
  return new HttpError(502, `TTS 资源配置错误：${message}`);
}

/** 迁移未完成/不可迁移：固定 502 + error.code，要求用户重新保存资源。 */
export function ttsResaveError(reasonText: unknown = '') {
  const suffix = reasonText ? `：${reasonText}` : '';
  return new HttpError(
    502,
    `TTS 资源配置错误${suffix}；该 TTS 资源需要重新保存配置（tts_resource_needs_resave）`,
    { error: { code: 'tts_resource_needs_resave' } },
  );
}

export function ttsTypeConfig(ai: unknown): TtsTypeConfig {
  const view = ai as TtsAiView | null | undefined;
  // 边界：资源 typeConfig JSON；对象/非数组守卫之后按键值读取。
  return view?.typeConfig && typeof view.typeConfig === 'object' && !Array.isArray(view.typeConfig)
    ? (view.typeConfig as TtsTypeConfig)
    : {};
}

/**
 * TTS 上游供应商：typeConfig.provider 是唯一事实来源。
 * 缺失或非法一律按“需重新保存”处理（502 + tts_resource_needs_resave），
 * 不从端点反推，也不静默降级成 openai。
 */
export function resolveTtsProvider(ai: unknown) {
  const config = ttsTypeConfig(ai);
  const provider = String(config.provider ?? '')
    .trim()
    .toLowerCase();
  if (!provider) throw ttsResaveError('缺少上游供应商 provider');
  if (!TTS_PROVIDER_SET.has(provider)) {
    throw ttsResaveError(`未知的上游供应商「${provider.slice(0, 32)}」`);
  }
  return provider;
}

export function ttsTrimString(value: unknown, maxLength: number) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (!text || Array.from(text).length > maxLength || TTS_CONTROL_RE.test(text)) return '';
  return text;
}

export function ttsResourceText(config: TtsTypeConfig, key: string, maxLength = 128) {
  const value = config[key];
  if (value === undefined || value === null || value === '') return '';
  const text = ttsTrimString(value, maxLength);
  if (!text)
    throw ttsConfigError(`${key} 不合法（不能为空、超过 ${maxLength} 字符或包含控制字符）`);
  return text;
}

export function ttsResourceEnum(
  config: TtsTypeConfig,
  key: string,
  allowed: ReadonlyArray<string>,
  fallback: string,
) {
  const value = config[key];
  if (value === undefined || value === null || value === '') return fallback;
  const text = String(value).trim().toLowerCase();
  if (!allowed.includes(text)) {
    throw ttsConfigError(`${key}「${text.slice(0, 32)}」不受支持；可选：${allowed.join(' / ')}`);
  }
  return text;
}

export function ttsResourceSampleRate(config: TtsTypeConfig) {
  const value = config.sampleRate;
  if (value === undefined || value === null || value === '') return TTS_DEFAULT_SAMPLE_RATE;
  const number = Number(value);
  if (!TTS_SAMPLE_RATES.includes(number)) {
    throw ttsConfigError(`sampleRate「${String(value).slice(0, 16)}」不受支持`);
  }
  return number;
}

export function ttsResourceId(config: TtsTypeConfig) {
  const value = config.resourceId;
  if (value === undefined || value === null || value === '') return TTS_DEFAULT_RESOURCE_ID;
  const text = String(value).trim();
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(text)) {
    throw ttsConfigError('resourceId 只能包含字母、数字、点、下划线、短横线，最长 64 个字符');
  }
  return text;
}

export function ttsAzureApiVersion(config: TtsTypeConfig) {
  const value = config.apiVersion;
  if (value === undefined || value === null || value === '') return TTS_DEFAULT_AZURE_API_VERSION;
  const text = String(value).trim();
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(text)) {
    throw ttsConfigError('apiVersion 格式应类似 2024-02-15-preview');
  }
  return text;
}

export function ttsVolcCluster(config: TtsTypeConfig) {
  const value = config.cluster;
  if (value === undefined || value === null || value === '') return TTS_DEFAULT_CLUSTER;
  const text = String(value).trim();
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(text)) {
    throw ttsConfigError('cluster 只能包含字母、数字、点、下划线、短横线，最长 64 个字符');
  }
  return text;
}

export function ttsV3Protocol(config: TtsTypeConfig) {
  const protocol = ttsResourceEnum(
    config,
    'protocol',
    ['http-chunked', 'sse'],
    TTS_DEFAULT_PROTOCOL,
  );
  if (protocol !== 'http-chunked') {
    throw ttsResaveError('当前协议暂不支持，请选择 http-chunked');
  }
  return protocol;
}

export function ttsV3AuthMode(config: TtsTypeConfig) {
  return ttsResourceEnum(config, 'authMode', ['new-console', 'legacy'], TTS_DEFAULT_AUTH_MODE);
}

/**
 * 统一格式解析：请求 response_format 优先，其次资源 format，最后 mp3。
 * openai/azure 不再有透传例外；适配型 provider 按各自格式矩阵拒绝或映射。
 */
export function ttsRequestFormat(provider: string, config: TtsTypeConfig, body: unknown) {
  const view = body as TtsBodyView | null | undefined;
  let requested = '';
  if (view?.response_format !== undefined && view?.response_format !== null) {
    if (typeof view.response_format !== 'string') {
      throw new HttpError(400, 'response_format 必须是字符串');
    }
    requested = view.response_format.trim().toLowerCase();
  }
  const allowed = formatsOf(provider);
  // 火山 v1 的 New API 口径：未知格式按 mp3 声明，不拒绝请求。
  if (provider === 'volcengine-v1' && requested && !allowed.includes(requested)) {
    requested = 'mp3';
  }
  if (provider !== 'volcengine-v1' && requested && !allowed.includes(requested)) {
    throw new HttpError(
      400,
      `response_format「${requested.slice(0, 32)}」不受支持；该上游仅支持 ${allowed
        .map((item) => (item === 'ogg_opus' ? 'opus' : item))
        .join(' / ')}`,
    );
  }
  const configuredRaw = config.format;
  let configured = '';
  if (configuredRaw !== undefined && configuredRaw !== null && configuredRaw !== '') {
    if (typeof configuredRaw !== 'string') throw ttsConfigError('format 必须是字符串');
    configured = configuredRaw.trim().toLowerCase();
    if (!allowed.includes(configured)) {
      if (provider === 'volcengine-v1') {
        configured = 'mp3';
      } else {
        throw ttsConfigError(`默认格式「${configured.slice(0, 32)}」不受当前上游支持`);
      }
    }
  }
  return requested || configured || TTS_DEFAULT_FORMAT;
}

export function ttsRequestSpeed(provider: string, body: unknown) {
  const view = body as TtsBodyView | null | undefined;
  if (view?.speed === undefined || view?.speed === null) return undefined;
  // openai/azure 维持透传，由上游校验；适配型 provider 在网关侧显式校验。
  if (provider === 'openai' || provider === 'azure') return undefined;
  const speed = typeof view.speed === 'number' ? view.speed : Number(String(view.speed).trim());
  if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) {
    throw new HttpError(400, 'speed 必须是 0.5–2.0 之间的数值');
  }
  return speed;
}

export function isVolcV1Voice(value: string) {
  return /_(mars|conversation_wvae)_bigtts$/i.test(value);
}
