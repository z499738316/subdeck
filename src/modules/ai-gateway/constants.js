import { AI_TTS_PROVIDERS } from '../../shared/ai/protocol/index.js';
import {
  budgetHttpError,
  checkBudgetScope,
  tokenBudgetAppliesToAggregate,
} from './usage/budget.js';

const UPSTREAM_TIMEOUT_MS = 60_000;
// 与管理端“测试连接”共用同一个上游超时；思考模型冷启动可能超过 20 秒，
// 过短的超时会把真实可用但较慢的上游误判为失败。
const TEST_TIMEOUT_MS = 60_000;
const MAX_UPSTREAM_BYTES = 32 * 1024 * 1024;
const ERROR_BODY_LIMIT = 64 * 1024;
const MAX_ANTHROPIC_TOKENS = 200_000;
// count_tokens 是辅助接口，超时后回退本地估算，不能拖慢 Claude Code 的主请求。
const COUNT_TOKENS_TIMEOUT_MS = 10_000;
const COUNT_TOKENS_NEGATIVE_TTL_MS = 10 * 60_000;
// 错误响应体只用于脱敏后的管理端排障，读取超时不应拖住故障转移。
const ERROR_BODY_TIMEOUT_MS = 5_000;
const GATEWAY_USER_AGENT = 'Sub-Deck-AI-Gateway';

/* ------------------------------------------------------------------ */
/* 非对话网关常量                                                       */
/* ------------------------------------------------------------------ */

/** 非对话入口按类型区分上游超时（毫秒）。 */
const NONCHAT_TIMEOUTS = {
  embeddings: 60_000,
  rerank: 60_000,
  moderation: 60_000,
  tts: 120_000,
  asr: 300_000,
  image: 300_000,
  video: 600_000,
};
const VIDEO_QUERY_TIMEOUT_MS = 120_000;
/** 视频内容下载单次上限（512MB），与 JSON 入口的 32MB 上限分开。 */
export const MAX_VIDEO_CONTENT_BYTES = 512 * 1024 * 1024;
/** ASR multipart 请求体上限（25MB）。 */
export const MAX_ASR_BODY_BYTES = 25 * 1024 * 1024;
/**
 * ASR 准入：全局并发与在途缓冲上限。
 * 单请求最多 25MB，读取期间还会产生一次 Buffer.concat 拷贝；没有准入时
 * 持有网关 accessToken 的客户端可以并发大量上传把进程打到 OOM。
 */
export const MAX_ASR_CONCURRENT = 2;
export const MAX_ASR_INFLIGHT_BYTES = 64 * 1024 * 1024;
/** 单个音频可信时长上限（6 小时）；超过按未知处理，避免伪造头部放大计费。 */
export const MAX_AUDIO_SECONDS = 6 * 60 * 60;
/** 图像单次张数硬上限，与 typeConfig.maxImages 的校验范围一致。 */
export const MAX_IMAGE_COUNT = 10;
/** 视频单次时长硬上限（秒）；资源配置 durations 时取更小的配置上限。 */
export const MAX_VIDEO_SECONDS = 3600;
/** 多 provider TTS 上限（01-requirements §9）。测试可显式注入更小值。 */
export const TTS_PROVIDERS = AI_TTS_PROVIDERS;
export const TTS_MAX_INPUT_CODEPOINTS = 300;
export const TTS_MAX_AUDIO_BYTES = 32 * 1024 * 1024;
/** 管理员 TTS 连接测试/试听固定短句（恰好 20 个 Unicode 码点，不支持自定义文本）。 */
export const TTS_TEST_AUDIO_TEXT = '你好，这是 Subdeck TTS 试听';
/** 试听音频随管理员测试响应返回的上限；只在管理端生效，公开 /cc 仍按 32MB。 */
export const TTS_TEST_AUDIO_MAX_BYTES = 2 * 1024 * 1024;
export const TTS_MAX_RESPONSE_BYTES = 48 * 1024 * 1024;
export const TTS_MAX_LINE_BYTES = 8 * 1024 * 1024;
export const TTS_DEFAULT_SAMPLE_RATE = 24000;
export const TTS_DEFAULT_FORMAT = 'mp3';
export const TTS_DEFAULT_VOICE = 'zh_female_xiaohe_uranus_bigtts';
export const TTS_DEFAULT_RESOURCE_ID = 'seed-tts-2.0';
export const TTS_DEFAULT_CLUSTER = 'volcano_tts';
export const TTS_DEFAULT_AZURE_API_VERSION = '2024-02-15-preview';
export const TTS_DEFAULT_AUTH_MODE = 'new-console';
export const TTS_DEFAULT_PROTOCOL = 'http-chunked';
const TTS_SAMPLE_RATES = [8000, 16000, 22050, 24000, 32000, 44100, 48000];
const TTS_PROVIDER_SET = new Set(TTS_PROVIDERS);
const TTS_FORMAT_CONTENT_TYPES = {
  mp3: 'audio/mpeg',
  opus: 'audio/ogg',
  ogg_opus: 'audio/ogg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  aac: 'audio/aac',
  pcm: 'application/octet-stream',
};
const TTS_FORMATS_BY_PROVIDER = {
  openai: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
  azure: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
  'volcengine-v1': ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
  // 入站沿用 OpenAI 的 opus 名，构造上游请求时再映射为 ogg_opus；
  // 资源配置（UI）保存的是 ogg_opus，两者都接受。
  'volcengine-v3': ['mp3', 'pcm', 'opus', 'ogg_opus'],
  minimax: ['mp3', 'pcm', 'flac', 'wav'],
};
const TTS_PROVIDER_PATHS = {
  openai: '/v1/audio/speech',
  // Azure 的真实路径由适配器用 deployment + apiVersion 拼接，端点行只做展示。
  azure: '/openai/deployments/{model}/audio/speech',
  'volcengine-v1': '/api/v1/tts',
  'volcengine-v3': '/api/v3/tts/unidirectional',
  minimax: '/v1/t2a_v2',
};
const TTS_OPENAI_VOICE_MAP = {
  alloy: 'zh_male_M392_conversation_wvae_bigtts',
  echo: 'zh_male_wenhao_mars_bigtts',
  fable: 'zh_female_tianmei_mars_bigtts',
  onyx: 'zh_male_zhibei_mars_bigtts',
  nova: 'zh_female_shuangkuaisisi_mars_bigtts',
  shimmer: 'zh_female_cancan_mars_bigtts',
};
const TTS_V3_RESOURCE_2 = new Set(['seed-tts-2.0', 'seed-icl-2.0']);
const VOLC_TTS_SUCCESS_CODE = 20000000;
const VOLC_V1_SUCCESS_CODE = 3000;
// 用码点拼接而不是带控制字符的正则字面量，满足 no-control-regex；匹配集合与旧值完全一致。
const TTS_CONTROL_RE = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]`,
);
const VIDEO_ID_PREFIX = 'sdv1';
const VIDEO_ID_SIGNING_LABEL = 'subdeck:video-id:v1';
const VIDEO_ID_SIGNATURE_BYTES = 16;
const VIDEO_ID_MAX_PAYLOAD_BYTES = 4096;
const VIDEO_ID_MAX_UPSTREAM_LENGTH = 512;

/** 公开网关响应统一 CORS 头（与 server.js 旧常量值逐字一致）。 */
const AI_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, x-api-key, authorization, anthropic-version, anthropic-beta, x-access-token',
  'Access-Control-Expose-Headers': 'request-id, x-request-id',
  'Access-Control-Max-Age': '86400',
};

/**
 * 非对话聚合预算前置检查：ASR 需要在读取 25MB body 之前就拒绝。
 * 与 requestNonChatWithFailover 的聚合预算语义完全一致。
 */
export function assertNonChatAggregateBudget(aggregate) {
  const block = checkBudgetScope({
    scopeType: 'aggregate',
    scopeId: aggregate?.id || 0,
    name: aggregate?.name || '',
    budget: aggregate?.config?.budget,
    tokenBudget: tokenBudgetAppliesToAggregate(aggregate),
  });
  if (block) throw budgetHttpError(block);
}

export {
  AI_CORS_HEADERS,
  COUNT_TOKENS_NEGATIVE_TTL_MS,
  COUNT_TOKENS_TIMEOUT_MS,
  ERROR_BODY_LIMIT,
  ERROR_BODY_TIMEOUT_MS,
  GATEWAY_USER_AGENT,
  MAX_ANTHROPIC_TOKENS,
  MAX_UPSTREAM_BYTES,
  NONCHAT_TIMEOUTS,
  TEST_TIMEOUT_MS,
  TTS_CONTROL_RE,
  TTS_FORMAT_CONTENT_TYPES,
  TTS_FORMATS_BY_PROVIDER,
  TTS_OPENAI_VOICE_MAP,
  TTS_PROVIDER_PATHS,
  TTS_PROVIDER_SET,
  TTS_SAMPLE_RATES,
  TTS_V3_RESOURCE_2,
  UPSTREAM_TIMEOUT_MS,
  VIDEO_ID_MAX_PAYLOAD_BYTES,
  VIDEO_ID_MAX_UPSTREAM_LENGTH,
  VIDEO_ID_PREFIX,
  VIDEO_ID_SIGNATURE_BYTES,
  VIDEO_ID_SIGNING_LABEL,
  VIDEO_QUERY_TIMEOUT_MS,
  VOLC_TTS_SUCCESS_CODE,
  VOLC_V1_SUCCESS_CODE,
};
