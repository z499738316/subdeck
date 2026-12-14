import { aiEndpointSemantic, normalizeAiAuthMode } from './catalog-endpoint.js';
import type { AiJsonObject, AiModelResource } from '../../../types/ai.js';

/*
 * TTS 上游供应商（1.34.0）。provider 是 TTS 资源的唯一事实来源，定义在协议层，
 * 供网关适配、保存校验、启动迁移和只读迁移态字段共同使用，避免多处枚举漂移。
 */
export const AI_TTS_PROVIDERS: string[] = [
  'openai',
  'azure',
  'volcengine-v1',
  'volcengine-v3',
  'minimax',
];
const AI_TTS_PROVIDER_SET = new Set(AI_TTS_PROVIDERS);

/** TTS 资源“需重新保存”的固定原因码与文案（只读响应、不落库）。 */
export const AI_TTS_RESAVE_REASON_TEXT = {
  missing_provider: '缺少上游供应商（provider）',
  invalid_provider: '上游供应商不是受支持的五种之一',
  missing_base_url: '缺少接口地址',
  missing_key: '需要鉴权但未保存 API Key',
  invalid_type_config: '类型配置不是有效 JSON 对象',
  missing_audio_speech_endpoint: '缺少 audio-speech 端点',
  legacy_single_provider: '含未发布的单厂商 volc-tts/speaker 结构',
};
export const AI_TTS_RESAVE_MESSAGE = '该 TTS 资源需要重新保存配置';

function rawTypeConfigInvalid(rawTypeConfig: unknown) {
  if (typeof rawTypeConfig !== 'string' || !rawTypeConfig.trim()) return false;
  try {
    const parsedRaw: unknown = JSON.parse(rawTypeConfig);
    return !parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw);
  } catch {
    return true;
  }
}

function providerReasons(rawProvider: unknown) {
  // C-3：只有缺失或空字符串才是“缺少 provider”；数字/对象/数组等非字符串
  // 和未知字符串都必须保持原值并标记为非法，不能静默当成缺失再回填 openai。
  const providerMissing =
    rawProvider === undefined ||
    rawProvider === null ||
    (typeof rawProvider === 'string' && !rawProvider.trim());
  const provider = typeof rawProvider === 'string' ? rawProvider.trim().toLowerCase() : '';
  if (providerMissing) return ['missing_provider'];
  if (!provider || !AI_TTS_PROVIDER_SET.has(provider)) return ['invalid_provider'];
  return [];
}

function legacySingleProviderReason(
  config: AiJsonObject,
  rawTypeConfig: unknown,
  rawEndpoints: unknown,
) {
  const speaker = typeof config.speaker === 'string' ? config.speaker.trim() : '';
  let legacyRawConfig = false;
  if (typeof rawTypeConfig === 'string' && rawTypeConfig.trim()) {
    try {
      const parsed: AiJsonObject | null = JSON.parse(rawTypeConfig);
      legacyRawConfig =
        Boolean(parsed) &&
        parsed !== null &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        typeof parsed.speaker === 'string' &&
        Boolean(parsed.speaker.trim());
    } catch {
      /* JSON 损坏已由 invalid_type_config 覆盖 */
    }
  }
  // 只把未发布的 volc-tts 端点类型视为旧单厂商结构；audio-speech +
  // /api/v3/tts/unidirectional 是新版 v3 资源的正常路径，不能误判。
  let legacyEndpoint = false;
  if (typeof rawEndpoints === 'string' && rawEndpoints.trim()) {
    try {
      const parsed: unknown = JSON.parse(rawEndpoints);
      if (Array.isArray(parsed)) {
        legacyEndpoint = parsed.some(
          (item) =>
            String(item?.type || '')
              .trim()
              .toLowerCase() === 'volc-tts',
        );
      }
    } catch {
      legacyEndpoint = /volc-tts/i.test(rawEndpoints);
    }
  }
  return Boolean(speaker || legacyRawConfig || legacyEndpoint);
}

/**
 * 计算 TTS 资源的迁移/重存状态。只读取入参，不写库。
 * rawTypeConfig / rawEndpoints 用于识别启动迁移未清理的旧单厂商结构；
 * 运行时校验省略这两个参数，仍能通过 provider/baseUrl/Key/端点判断。
 */
export function ttsResaveReasons(
  ai: AiModelResource | null | undefined,
  {
    rawTypeConfig = null,
    rawEndpoints = null,
  }: { rawTypeConfig?: unknown; rawEndpoints?: unknown } = {},
) {
  const reasons: string[] = [];
  const typeConfig = ai?.typeConfig;
  const validTypeConfig =
    Boolean(typeConfig) && typeof typeConfig === 'object' && !Array.isArray(typeConfig);
  if (!validTypeConfig || rawTypeConfigInvalid(rawTypeConfig)) {
    reasons.push('invalid_type_config');
  }
  const config: AiJsonObject = validTypeConfig ? typeConfig : {};
  reasons.push(...providerReasons(config.provider));
  if (!String(ai?.baseUrl ?? '').trim()) reasons.push('missing_base_url');
  if (normalizeAiAuthMode(ai?.auth) !== 'none' && !ai?.hasKey) {
    reasons.push('missing_key');
  }
  const endpoints = Array.isArray(ai?.endpoints) ? ai.endpoints : [];
  if (!endpoints.some((endpoint) => aiEndpointSemantic(endpoint) === 'audio-speech')) {
    reasons.push('missing_audio_speech_endpoint');
  }
  if (legacySingleProviderReason(config, rawTypeConfig, rawEndpoints)) {
    reasons.push('legacy_single_provider');
  }
  return [...new Set(reasons)];
}
