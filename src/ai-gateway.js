import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  aiEndpointInfo,
  aiEndpointSemantic,
  estimateAnthropicTokens,
  anthropicToOpenAiRequest,
  openAiToAnthropicRequest,
  openAiResponseToAnthropic,
  anthropicResponseToOpenAi,
  OpenAiToAnthropicStream,
  AnthropicToOpenAiStream,
  openAiCompletionToSse,
  anthropicMessageToSse,
  readSseEvents,
  readSseRawBlocks,
  sseEvent,
  hasMeaningfulUpstreamError,
  buildAiEndpoint,
  buildAiEndpointUrl,
  buildCountTokensEndpointPath,
  defaultAiEndpoints,
  defaultAnthropicVersion,
  findAiEndpoint,
  inferAiModelType,
  normalizeAiAuthMode,
  normalizeAiModelType,
  normalizeAiScene,
  aiModelTypeInfo,
  aiSceneAcceptsModelType,
  aiSceneInfo,
  aiDefaultBillingUnit,
  AI_TTS_PROVIDERS,
  AI_TTS_RESAVE_REASON_TEXT,
  ttsResaveReasons,
} from './ai-protocol.js';
import { decryptSecret, getSecretKey } from './crypto.js';
import { findResourceById, findResourceRowById } from './db.js';
import { HttpError } from './errors.js';
import { readAiThinkingMode, readAiThinkingMinMaxTokens, readAiThinkingOverride } from './settings.js';
import { assertSafeUrl } from './tvbox.js';
import {
  budgetHttpError,
  checkBudgetScope,
  tokenBudgetAppliesToAggregate,
  tokenBudgetAppliesToModel,
} from './ai-budget.js';
import {
  hasEnabledExtraKeys,
  markUpstreamKeyFailure,
  markUpstreamKeySuccess,
  selectUpstreamKeys,
} from './ai-upstream-keys.js';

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
const TTS_CONTROL_RE = /[\u0000-\u001f\u007f]/;
const VIDEO_ID_PREFIX = 'sdv1';
const VIDEO_ID_SIGNING_LABEL = 'subdeck:video-id:v1';
const VIDEO_ID_SIGNATURE_BYTES = 16;
const VIDEO_ID_MAX_PAYLOAD_BYTES = 4096;
const VIDEO_ID_MAX_UPSTREAM_LENGTH = 512;

const cooldowns = new Map();
const countTokensUnsupportedUntil = new Map();
let asrInflightRequests = 0;
let asrInflightBytes = 0;

/**
 * ASR 准入：成功返回 release 函数，容量不足返回 null。
 * 未带 Content-Length 的 chunked 上传按最大请求体预留，保证最坏情况也有上界。
 */
export function acquireAsrCapacity(declaredBytes = 0) {
  const declared = Number(declaredBytes);
  const reservation = Number.isFinite(declared) && declared > 0
    ? Math.min(Math.ceil(declared), MAX_ASR_BODY_BYTES)
    : MAX_ASR_BODY_BYTES;
  if (
    asrInflightRequests >= MAX_ASR_CONCURRENT ||
    asrInflightBytes + reservation > MAX_ASR_INFLIGHT_BYTES
  ) {
    return null;
  }
  asrInflightRequests += 1;
  asrInflightBytes += reservation;
  let released = false;
  return function releaseAsrCapacity() {
    if (released) return;
    released = true;
    asrInflightRequests = Math.max(0, asrInflightRequests - 1);
    asrInflightBytes = Math.max(0, asrInflightBytes - reservation);
  };
}

/** 只读快照，供测试与排障使用。 */
export function asrCapacityState() {
  return { requests: asrInflightRequests, bytes: asrInflightBytes };
}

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

const DEFAULT_MODEL_WEIGHT = 10;
const MIN_MODEL_WEIGHT = 1;
const MAX_MODEL_WEIGHT = 100;

// 权重抽样使用的随机源：默认 Math.random，测试可注入确定性序列。
let randomSource = Math.random;

/** 测试用：注入确定性随机源；传非函数时恢复 Math.random。 */
export function setAiGatewayRandomSource(fn) {
  randomSource = typeof fn === 'function' ? fn : Math.random;
}

/** 读取一次随机值并安全夹到 [0, 1)，避免注入源返回越界/非数值破坏抽样。 */
function nextRandom() {
  let value;
  try {
    value = Number(randomSource());
  } catch {
    return 0;
  }
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1 - Number.EPSILON;
  return value;
}

/** 权重有效性：1–100 整数（API 写入允许数字字符串）才生效，否则按默认 10。 */
function normalizeModelWeight(value) {
  let weight = value;
  if (typeof value === 'string' && value.trim() !== '') weight = Number(value);
  if (
    typeof weight === 'number' &&
    Number.isInteger(weight) &&
    weight >= MIN_MODEL_WEIGHT &&
    weight <= MAX_MODEL_WEIGHT
  ) {
    return weight;
  }
  return DEFAULT_MODEL_WEIGHT;
}

function modelWeightOf(aggregate, resourceId) {
  const weights = aggregate?.config?.modelWeights;
  if (!weights || typeof weights !== 'object' || Array.isArray(weights)) {
    return DEFAULT_MODEL_WEIGHT;
  }
  const key = String(resourceId);
  if (!Object.hasOwn(weights, key)) return DEFAULT_MODEL_WEIGHT;
  return normalizeModelWeight(weights[key]);
}

export class AiUpstreamError extends Error {
  constructor(message, {
    status = 502,
    upstreamStatus = 0,
    retryable = true,
    detail = '',
    headers = null,
    errorExtra = null,
    ttsAudioFailure = '',
  } = {}) {
    super(String(message || 'AI 上游请求失败'));
    this.name = 'AiUpstreamError';
    this.status = status;
    this.upstreamStatus = upstreamStatus;
    this.retryable = retryable;
    // 脱敏后的上游详情只用于管理端“测试连接”与本地排障，不直接返回给网关客户端。
    this.detail = String(detail || '');
    // 需要透传给客户端的响应头（目前仅 429 的 Retry-After），与 HttpError.extra 对齐。
    this.extra = {};
    if (headers && typeof headers === 'object') this.extra.headers = headers;
    // 迁移未完成时固定返回 error.code=tts_resource_needs_resave，不依赖 detail。
    if (errorExtra && typeof errorExtra === 'object') this.extra.error = errorExtra;
    // 管理员 TTS 连接测试的内部标记（'empty' | 'invalid'）：只由 testAiUpstream
    // 转成固定的 tts_test_audio_* code；公开 /cc 路径不读取、不暴露。
    this.ttsAudioFailure = ttsAudioFailure === 'empty' || ttsAudioFailure === 'invalid'
      ? ttsAudioFailure
      : '';
  }
}

/** 端点对应的上游协议：语义为 Anthropic Messages 的端点才走 Anthropic。 */
function endpointWire(endpoint) {
  return aiEndpointSemantic(endpoint) === 'anthropic' ? 'anthropic' : 'openai';
}

/**
 * 根据客户端入站接口选择上游端点。
 * - /v1/messages：优先 Anthropic 端点直通，其次用 OpenAI Chat 端点转换；
 * - /v1/chat/completions：优先 OpenAI Chat 端点直通，其次用 Anthropic 端点转换；
 * - /v1/responses 与 /v1/responses/compact：只直通对应端点，不做协议转换。
 * 自定义类型会按端点语义参与匹配（例如 deepseek + anthropic/v1/messages）。
 * 返回 null 表示该资源没有可服务这个入站接口的端点。
 */
export function selectUpstreamEndpoint(ai, inbound) {
  if (inbound === 'responses') {
    const endpoint = findAiEndpoint(ai, 'openai-response');
    return endpoint ? { endpoint, wire: endpointWire(endpoint) } : null;
  }
  if (inbound === 'responses-compact') {
    const endpoint = findAiEndpoint(ai, 'openai-response-compact');
    return endpoint ? { endpoint, wire: endpointWire(endpoint) } : null;
  }
  if (inbound === 'openai') {
    const direct = findAiEndpoint(ai, 'openai');
    if (direct) return { endpoint: direct, wire: endpointWire(direct) };
    const converted = findAiEndpoint(ai, 'anthropic');
    return converted
      ? { endpoint: converted, wire: endpointWire(converted) }
      : null;
  }
  const direct = findAiEndpoint(ai, 'anthropic');
  if (direct) return { endpoint: direct, wire: endpointWire(direct) };
  const converted = findAiEndpoint(ai, 'openai');
  return converted
    ? { endpoint: converted, wire: endpointWire(converted) }
    : null;
}

function missingEndpointMessage(inbound) {
  switch (inbound) {
    case 'openai':
      return '所选 AI 模型未配置 OpenAI Chat Completions 端点，请先在模型设置中添加';
    case 'responses':
      return '所选 AI 模型未配置 OpenAI Responses 端点（/v1/responses），请先在模型设置中添加';
    case 'responses-compact':
      return '所选 AI 模型未配置 OpenAI Responses Compact 端点（/v1/responses/compact），请先在模型设置中添加';
    default:
      return '所选 AI 模型未配置 Anthropic Messages 端点，请先在模型设置中添加';
  }
}

/** 资源的端点类型列表，供 /v1/models 的 supported_endpoint_types 使用。 */
function resourceEndpointTypes(ai) {
  return [...new Set(
    (Array.isArray(ai?.endpoints) && ai.endpoints.length
      ? ai.endpoints
      : defaultAiEndpoints(ai?.protocol)
    ).map((item) => item.type)
  )];
}

function enabledAiResources(aggregate) {
  const ids = Array.isArray(aggregate?.config?.modelIds) ? aggregate.config.modelIds : [];
  const resources = [];
  const seen = new Set();
  for (const rawId of ids) {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    const resource = findResourceById(id);
    if (resource && resource.kind === 'ai_model') resources.push(resource);
  }
  return resources;
}

export function listAiAggregateModels(aggregate) {
  // 只暴露客户端需要的信息；上游接口地址与描述不通过公开网关信息接口下发。
  // weight 是有效权重（1–100 整数，缺省 10），不是密钥，可明文展示。
  return enabledAiResources(aggregate).map((resource) => {
    const modelType = resource.ai?.modelType
      ? normalizeAiModelType(resource.ai.modelType)
      : inferAiModelType(resource.ai);
    return {
      id: resource.id,
      name: resource.name,
      model: resource.ai?.model || '',
      protocol: resource.ai?.protocol || 'anthropic',
      endpointTypes: resourceEndpointTypes(resource.ai),
      modelType,
      capabilities: Array.isArray(resource.ai?.capabilities)
        ? resource.ai.capabilities.filter((item) => typeof item === 'string')
        : [],
      pricingUnit:
        resource.ai?.pricing?.unit || aiModelTypeInfo(modelType)?.defaultPricingUnit || 'tokens',
      enabled: Boolean(resource.enabled),
      hasKey:
        Boolean(resource.ai?.hasKey) ||
        (resource.kind === 'ai_model' && hasEnabledExtraKeys(resource.id)),
      auth: normalizeAiAuthMode(resource.ai?.auth),
      weight: modelWeightOf(aggregate, resource.id),
    };
  });
}

function isAiResourceReady(resource) {
  if (normalizeAiAuthMode(resource?.ai?.auth) === 'none') return true;
  if (resource?.ai?.hasKey) return true;
  // D8：没有默认 ai_key 但配置了启用的上游额外 key，也算可用；
  // 未配置额外 key 时结果与 1.29.1 完全一致。
  return resource?.kind === 'ai_model' && hasEnabledExtraKeys(resource.id);
}

/** 按聚合 config.modelIds 顺序排列候选；不在列表中的资源保持原有相对顺序排在最后。 */
function orderByModelIds(aggregate, resources) {
  const ids = Array.isArray(aggregate?.config?.modelIds) ? aggregate.config.modelIds : [];
  if (!ids.length) return resources;
  const positions = new Map();
  for (const rawId of ids) {
    const id = Number(rawId);
    if (Number.isInteger(id) && id > 0 && !positions.has(id)) {
      positions.set(id, positions.size);
    }
  }
  if (!positions.size) return resources;
  const tail = Number.MAX_SAFE_INTEGER;
  return resources
    .map((resource, index) => ({ resource, index }))
    .sort((a, b) => {
      const aPos = positions.has(a.resource.id) ? positions.get(a.resource.id) : tail;
      const bPos = positions.has(b.resource.id) ? positions.get(b.resource.id) : tail;
      return aPos - bPos || a.index - b.index;
    })
    .map((entry) => entry.resource);
}

/**
 * 在给定候选池内按权重做不放回抽样，返回完整尝试顺序。
 * 权重在池内重新归一化（总和不必为 100）；同一池内绝不重复。
 */
function weightedOrder(pool, aggregate) {
  const remaining = pool.map((resource) => ({
    resource,
    weight: modelWeightOf(aggregate, resource.id),
  }));
  const ordered = [];
  while (remaining.length) {
    const total = remaining.reduce((sum, item) => sum + item.weight, 0);
    // nextRandom() 严格小于 1，target 一定落在 [0, total) 内。
    let target = nextRandom() * total;
    let picked = remaining.length - 1;
    for (let index = 0; index < remaining.length; index += 1) {
      target -= remaining[index].weight;
      if (target < 0) {
        picked = index;
        break;
      }
    }
    ordered.push(remaining[picked].resource);
    remaining.splice(picked, 1);
  }
  return ordered;
}

/**
 * 选出本次请求的候选顺序。
 * - 停用或未配置 API Key 的模型直接排除；
 * - first：严格按已选顺序返回全部可用模型，冷却不改变起点，权重运行时忽略；
 *   是否真的切换下一个由 failover 决定（见 requestWithFailover）；
 * - normal：权重不参与路由，必须按客户端 model 选择同名资源，见 normalCandidates；
 * - 其余所有策略（weighted、旧 random/round_robin、未知/缺失）都按权重不放回抽样：
 *   每次请求独立、无跨请求游标；先非冷却池，再冷却池，各自按权重重新归一化。
 */
export function orderCandidates(aggregate, resources, now = Date.now(), { advance = true } = {}) {
  void advance; // 旧轮询实现的遗留参数：保留签名兼容调用方，权重抽样没有游标可推进。
  const enabled = orderByModelIds(aggregate, resources).filter((resource) => resource.enabled);
  if (!enabled.length) {
    throw new HttpError(503, '聚合中没有可用的 AI 模型');
  }
  const ready = enabled.filter(isAiResourceReady);
  if (!ready.length) {
    throw new HttpError(503, '所选 AI 模型均未配置 API Key');
  }

  if (aggregate?.config?.strategy === 'first') {
    // “首个生效”：按已选顺序排列，始终从第 1 个可用模型开始；
    // failover=false 时 requestWithFailover 只取第一个，true 时按顺序尝试下一个。
    return ready;
  }

  if (aggregate?.config?.strategy === 'normal') {
    // 常规策略必须带客户端 model；调用方应改用 normalCandidates。
    // 显式报错，避免把它静默当成权重抽样。
    throw new HttpError(400, '常规策略需要客户端 model 才能选择上游');
  }

  const available = ready.filter((resource) => (cooldowns.get(resource.id) || 0) <= now);
  const cooling = ready.filter((resource) => (cooldowns.get(resource.id) || 0) > now);
  return [...weightedOrder(available, aggregate), ...weightedOrder(cooling, aggregate)];
}

/* ------------------------------------------------------------------ */
/* 常规策略（normal）                                                    */
/* ------------------------------------------------------------------ */

const CLIENT_MODEL_MAX_LENGTH = 120;

/** 客户端请求模型名：只接受字符串并去掉首尾空白；常规策略按它精确匹配。 */
export function normalizeClientModel(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function isNormalStrategy(aggregate) {
  return aggregate?.config?.strategy === 'normal';
}

function clientModelLabel(model) {
  return model.length > CLIENT_MODEL_MAX_LENGTH ? model.slice(0, CLIENT_MODEL_MAX_LENGTH) : model;
}

/**
 * 常规策略的本地错误体。Anthropic SDK 只看状态 + error.type；
 * OpenAI / Responses 还需要 code=model_not_found，但绝不能出现在 Anthropic 响应里。
 */
function normalModelNotFoundError(model, inbound) {
  const message = `模型「${clientModelLabel(model)}」不在该聚合的模型池中`;
  const extra =
    inbound === 'openai' || inbound === 'responses' || inbound === 'responses-compact'
      ? { error: { code: 'model_not_found' } }
      : {};
  return new HttpError(404, message, extra);
}

function normalModelUnavailableError(model) {
  return new HttpError(503, `模型「${clientModelLabel(model)}」当前没有可用上游`);
}

function normalMissingModelError(inbound) {
  const extra =
    inbound === 'openai' || inbound === 'responses' || inbound === 'responses-compact'
      ? { error: { param: 'model' } }
      : {};
  return new HttpError(400, 'model 必须是非空字符串', extra);
}

/**
 * 常规策略候选：只使用聚合 modelIds 内、ai.model 与客户端 model 精确同名
 * （去首尾空白、区分大小写）的资源。
 * - 池内没有同名资源 → 404（模型不存在），不请求任何上游；
 * - 同名资源全部停用 / 无 Key → 503（存在但当前不可用）；
 * - 返回顺序：modelIds 顺序；非冷却在前、冷却在后，分区内仍保持 modelIds 顺序。
 * 端点能力由调用方按当前入站过滤（failover=false 取第一个能服务该入站的资源）。
 */
export function normalCandidates(aggregate, resources, clientModel, now = Date.now(), {
  inbound = 'anthropic',
} = {}) {
  const model = normalizeClientModel(clientModel);
  if (!model) throw normalMissingModelError(inbound);
  const ids = Array.isArray(aggregate?.config?.modelIds) ? aggregate.config.modelIds : [];
  const positions = new Map();
  for (const rawId of ids) {
    const id = Number(rawId);
    if (Number.isInteger(id) && id > 0 && !positions.has(id)) {
      positions.set(id, positions.size);
    }
  }
  const seen = new Set();
  const named = [];
  for (const resource of Array.isArray(resources) ? resources : []) {
    const id = Number(resource?.id);
    // 模型池严格限定为聚合 modelIds；聚合外的同名资源永远不参与。
    if (!positions.has(id) || seen.has(id)) continue;
    seen.add(id);
    if (String(resource?.ai?.model || '').trim() !== model) continue;
    named.push({ resource, position: positions.get(id) });
  }
  if (!named.length) throw normalModelNotFoundError(model, inbound);
  named.sort((a, b) => a.position - b.position);
  const eligible = named
    .map((item) => item.resource)
    .filter((resource) => resource.enabled && isAiResourceReady(resource));
  if (!eligible.length) throw normalModelUnavailableError(model);
  const available = eligible.filter((resource) => (cooldowns.get(resource.id) || 0) <= now);
  const cooling = eligible.filter((resource) => (cooldowns.get(resource.id) || 0) > now);
  return [...available, ...cooling];
}

function markCooldown(resourceId, status) {
  const duration = status === 429 ? 30_000 : status >= 500 || !status ? 15_000 : 10_000;
  cooldowns.set(resourceId, Date.now() + duration);
}

function clearCooldown(resourceId) {
  cooldowns.delete(resourceId);
}

export function resetAiGatewayState() {
  cooldowns.clear();
  countTokensUnsupportedUntil.clear();
  randomSource = Math.random;
  asrInflightRequests = 0;
  asrInflightBytes = 0;
}

/*
 * ------------------------------------------------------------------
 * AI 请求指标采集（1.13.0，参考 new-api 消费日志）。
 *
 * 采集器随请求生命周期传递：handler 创建，流式/非流式发送函数在收到上游
 * 数据时更新，响应写完后经 onUsage 回调写进访问日志（server.js
 * setAccessContext）。
 * 安全红线（测试有对应断言）：只记录模型名、token 数、耗时、流式标记等
 * 非敏感指标；API Key、请求体、提示词/系统提示、带鉴权参数的上游 URL
 * 一律不得进入采集器，更不能进入日志。
 * ------------------------------------------------------------------
 */
function createUsageMetrics({ isStream = false, requestType = 'messages' } = {}) {
  return {
    startedAt: Date.now(),
    firstByteAt: 0,
    isStream,
    requestType,
    upstreamModel: '',
    upstreamRequestId: '',
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    noUsageFromUpstream: false,
    // 流式中途出现 error 帧（含降级输出）时置 true；只记布尔标记，
    // 错误报文原文不落库（维持安全取舍），detail.stream_error 供日志筛查。
    streamError: false,
    /** 首个上游数据帧（流式）或完整响应体（非流式）到达时调用，只记第一次。 */
    markFirstByte() {
      if (!this.firstByteAt) this.firstByteAt = Date.now();
    },
    firstByteMs() {
      return this.firstByteAt ? Math.max(0, this.firstByteAt - this.startedAt) : 0;
    },
    /** Anthropic usage（message_start / message_delta / 非流式 body.usage），last-wins。 */
    captureAnthropicUsage(usage) {
      if (!usage || typeof usage !== 'object') return;
      if (usage.input_tokens != null) {
        this.inputTokens = Math.max(0, Number(usage.input_tokens) || 0);
      }
      // message_delta 的 output_tokens 是累计值，最后一帧为准（last-wins）。
      if (usage.output_tokens != null) {
        this.outputTokens = Math.max(0, Number(usage.output_tokens) || 0);
      }
      if (usage.cache_read_input_tokens != null) {
        this.cacheReadTokens = Math.max(0, Number(usage.cache_read_input_tokens) || 0);
      }
      if (usage.cache_creation_input_tokens != null) {
        this.cacheCreationTokens = Math.max(0, Number(usage.cache_creation_input_tokens) || 0);
      }
    },
    /** OpenAI usage（body.usage / 流式末帧），last-wins。 */
    captureOpenAiUsage(usage) {
      if (!usage || typeof usage !== 'object') return;
      if (usage.prompt_tokens != null) {
        this.inputTokens = Math.max(0, Number(usage.prompt_tokens) || 0);
      }
      if (usage.completion_tokens != null) {
        this.outputTokens = Math.max(0, Number(usage.completion_tokens) || 0);
      }
      const cached = usage.prompt_tokens_details?.cached_tokens ?? usage.cached_tokens;
      if (cached != null) this.cacheReadTokens = Math.max(0, Number(cached) || 0);
    },
    /** OpenAI Responses usage：input_tokens / output_tokens，last-wins。 */
    captureResponsesUsage(usage) {
      if (!usage || typeof usage !== 'object') return;
      if (usage.input_tokens != null) {
        this.inputTokens = Math.max(0, Number(usage.input_tokens) || 0);
      }
      if (usage.output_tokens != null) {
        this.outputTokens = Math.max(0, Number(usage.output_tokens) || 0);
      }
      const cached = usage.input_tokens_details?.cached_tokens ?? usage.cached_tokens;
      if (cached != null) this.cacheReadTokens = Math.max(0, Number(cached) || 0);
    },
    captureUpstreamModel(value) {
      if (typeof value === 'string' && value.trim()) this.upstreamModel = value.trim().slice(0, 120);
    },
  };
}

/**
 * 从 Anthropic 原始 SSE 块里嗅探 message_start / message_delta 帧采集 usage。
 * 透传路径不做完整解析：只对含关键字的块尝试一次 JSON.parse，失败静默跳过，
 * 绝不因为指标采集影响转发。
 */
function captureAnthropicSseBlock(block, metrics) {
  if (!metrics) return;
  metrics.markFirstByte();
  if (!block.includes('message_start') && !block.includes('message_delta')) return;
  const dataLine = block
    .split('\n')
    .find((line) => line.startsWith('data:'));
  if (!dataLine) return;
  try {
    const event = JSON.parse(dataLine.slice(5).trim());
    if (event?.type === 'message_start') {
      metrics.captureAnthropicUsage(event.message?.usage);
      metrics.captureUpstreamModel(event.message?.model);
    } else if (event?.type === 'message_delta') {
      metrics.captureAnthropicUsage(event.usage);
    }
  } catch {
    /* 指标采集失败不影响流转发 */
  }
}

/** 从上游响应头提取请求 ID（只取头值本身，不含地址或鉴权信息）。 */
function captureUpstreamRequestId(response, metrics) {
  if (!metrics || typeof response?.headers?.get !== 'function') return;
  const id =
    response.headers.get('request-id') ||
    response.headers.get('x-request-id') ||
    response.headers.get('anthropic-request-id') ||
    '';
  if (id) metrics.upstreamRequestId = String(id).slice(0, 120);
}

/**
 * 响应写完后把指标经 onUsage 回调上报给 server.js（setAccessContext）。
 * detail 只放非敏感的补充字段；cache 仅在非零时写入，避免每条日志都带两个 0 键。
 * 上报失败静默吞掉，绝不影响网关响应。
 */
function reportUsage(onUsage, metrics, { model = '' } = {}) {
  if (typeof onUsage !== 'function' || !metrics) return;
  try {
    const detail = { request_type: metrics.requestType };
    if (metrics.cacheReadTokens > 0 || metrics.cacheCreationTokens > 0) {
      detail.cache = {
        read_tokens: metrics.cacheReadTokens,
        creation_tokens: metrics.cacheCreationTokens,
      };
    }
    if (metrics.upstreamRequestId) detail.upstream_request_id = metrics.upstreamRequestId;
    if (metrics.noUsageFromUpstream) detail.no_usage_from_upstream = true;
    if (metrics.streamError) detail.stream_error = true;
    onUsage({
      model,
      upstreamModel: metrics.upstreamModel,
      inputTokens: metrics.inputTokens,
      outputTokens: metrics.outputTokens,
      isStream: metrics.isStream,
      firstByteMs: metrics.firstByteMs(),
      detail,
    });
  } catch {
    /* 访问日志上报失败不能影响网关响应 */
  }
}

/**
 * Anthropic 上游的 thinking 兼容策略，按优先级从高到低解析：
 *
 * 1. 全局紧急覆盖（settings 表 ai_thinking_override，运行时可翻、立即生效）：
 *    always 一律注入 {type:"disabled"}，never 一律不注入，none 不覆盖；
 * 2. 每个模型资源的 ai.thinkingPolicy：always / never / auto（默认，跟随下层设置）；
 * 3. 设置页的模式与预算阈值（settings 表 ai_thinking_mode / ai_thinking_min_max_tokens）；
 * 4. 容器 env：AI_THINKING_MODE=passthrough 或 AI_THINKING_MIN_MAX_TOKENS=0 从不注入；
 * 5. 代码默认（off / 阈值 1024）。
 *
 * 3-5 层由 settings.js 的 readAiThinkingMode() / readAiThinkingMinMaxTokens() 逐级回落，
 * 都是直读 DB / env、无缓存，保存后对下一个请求立即生效。
 * 任何一级都不覆盖客户端的显式 thinking；OpenAI 上游永不注入。
 *
 * auto（阈值）语义：客户端没有显式提供 thinking 时，只在「思考可能有害」的情况下补
 * {type:"disabled"}——预算过小（思考会把 max_tokens 耗光，只剩一个被截断的
 * thinking 块、没有正文和 tool_use）或强制工具选择（部分思考模型不接受
 * tool_choice:any/tool 与 thinking 并存）。预算足够大且是 auto/未指定工具选择时
 * 不注入，保留上游默认行为，客户端才能看到思考流。
 * 阈值设为 0 是显式的「从不注入」开关，消息与 count_tokens 两条路径都遵守，
 * 等价于 passthrough 的效果；passthrough：完全不干预（上游不接受 disabled 时的逃生开关）。
 */
function thinkingMode() {
  // DB 设置 > env AI_THINKING_MODE > 'off'；非法值在 settings.js 里逐级回落。
  return readAiThinkingMode() === 'passthrough' ? 'passthrough' : 'off';
}

/** 低于这个 max_tokens 就补 thinking.disabled，避免思考耗光预算后返回空内容。 */
function thinkingMinMaxTokens() {
  // DB 设置 > env AI_THINKING_MIN_MAX_TOKENS > 默认 1024。只接受非负整数字面量
  // （允许首尾空白）；空值、小数、负数、超出安全整数范围的值一律回落下一层，
  // 保证解析失败时倒向「更保守地注入」而不是意外关闭注入。
  return readAiThinkingMinMaxTokens();
}

function hasForcedToolChoice(body) {
  const choice = body?.tool_choice;
  return !!choice && typeof choice === 'object' && (choice.type === 'any' || choice.type === 'tool');
}

function withDefaultThinkingDisabled(
  upstreamBody,
  ai,
  inbound,
  clientBody,
  upstreamWire = ai?.protocol
) {
  if (upstreamWire !== 'anthropic') return upstreamBody;
  // 客户端显式开启（或关闭）thinking 时保持原样；任何策略都不覆盖客户端的显式意图。
  if (
    inbound === 'anthropic' &&
    clientBody &&
    typeof clientBody === 'object' &&
    clientBody.thinking != null
  ) {
    return upstreamBody;
  }
  /*
   * 优先级从高到低：全局 DB 紧急覆盖 > 每个资源的策略 > 设置页的模式/阈值（DB）>
   * env（passthrough / 阈值）> 代码默认（off / 1024）。DB 各层都存 settings 表、
   * 运行时可翻、立即生效，是生产环境够不到 env 逃生开关时的保底机制。注入时返回
   * 新对象、不注入时返回原对象，调用点用引用相等判定是否触发「去字段重试」，
   * 这里不能多做一次浅拷贝。
   */
  const override = readAiThinkingOverride();
  if (override === 'always') {
    return { ...upstreamBody, thinking: { type: 'disabled' } };
  }
  if (override === 'never') return upstreamBody;

  const policy = ai?.thinkingPolicy || 'auto';
  if (policy === 'never') return upstreamBody;
  if (policy === 'always') {
    return { ...upstreamBody, thinking: { type: 'disabled' } };
  }

  // auto：跟随设置页/env 的模式与阈值（DB > env > 默认），与既有行为一致。
  if (thinkingMode() === 'passthrough') return upstreamBody;
  const minMaxTokens = thinkingMinMaxTokens();
  // 阈值 0 是「从不注入」：count_tokens 也必须遵守。否则对拒绝 thinking.disabled 的
  // 上游（Claude 5.x 等），每次 count_tokens 都要白付一次 400 + 静默重试往返；而
  // count_tokens 的 400 不进负缓存（只认 404/405/501/超时），Claude Code 又高频调用，
  // 延迟会翻倍。若上游 400 文案不含 "thinking"，重试还不触发，会永远静默回退本地估算。
  if (minMaxTokens === 0) return upstreamBody;
  // count_tokens 会在转发前删掉 max_tokens，这里拿不到整数预算，保持原有注入行为。
  const maxTokens = upstreamBody?.max_tokens;
  if (
    Number.isInteger(maxTokens) &&
    maxTokens >= minMaxTokens &&
    !hasForcedToolChoice(upstreamBody)
  ) {
    return upstreamBody;
  }
  return { ...upstreamBody, thinking: { type: 'disabled' } };
}

// Anthropic 当前的 thinking 类型：旧模型的 enabled/disabled、4.6+ 的 adaptive，
// 以及 Sonnet 5.5 的 between_tools。网关只做结构校验，具体模型支持哪些类型交给上游判断。
const THINKING_TYPES = new Set(['enabled', 'disabled', 'adaptive', 'between_tools']);

function validateThinking(body, { requireMaxTokens }) {
  if (body.thinking === undefined || body.thinking === null) return null;
  const thinking = body.thinking;
  if (!thinking || typeof thinking !== 'object' || Array.isArray(thinking)) {
    return 'thinking 必须是对象';
  }
  if (typeof thinking.type !== 'string' || !THINKING_TYPES.has(thinking.type)) {
    return 'thinking.type 只能是 enabled、disabled、adaptive 或 between_tools';
  }
  // 只有旧式手工预算需要校验；adaptive / between_tools 的深度由 output_config.effort 控制。
  if (thinking.type !== 'enabled') return null;
  if (!Number.isInteger(thinking.budget_tokens) || thinking.budget_tokens < 1) {
    return 'thinking.budget_tokens 必须是正整数';
  }
  if (
    requireMaxTokens &&
    Number.isInteger(body.max_tokens) &&
    thinking.budget_tokens >= body.max_tokens
  ) {
    return 'thinking.budget_tokens 必须小于 max_tokens';
  }
  const choice = body.tool_choice;
  if (
    requireMaxTokens &&
    choice &&
    typeof choice === 'object' &&
    (choice.type === 'any' || choice.type === 'tool')
  ) {
    return '开启 thinking 时 tool_choice 不能使用 any 或 tool，请改用 auto 或关闭 thinking';
  }
  return null;
}

/**
 * Anthropic Messages 入口的最小 schema 校验。
 * 只拦截会导致上游延迟报错或行为不一致的字段，不深入校验厂商扩展内容块。
 */
export function validateAnthropicMessagesBody(body, { requireMaxTokens = true } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return '请求体必须是 JSON 对象';
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return '请求体必须包含非空的 messages 数组';
  }
  if (typeof body.model !== 'string' || !body.model.trim()) {
    return 'model 必须是非空字符串';
  }
  for (const [index, message] of body.messages.entries()) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return 'messages 中的每一项都必须是对象';
    }
    if (
      message.role !== 'user' &&
      message.role !== 'assistant' &&
      message.role !== 'system'
    ) {
      return 'messages 的 role 只能是 user、assistant 或 system';
    }
    // 官方协议只允许 system 出现在顶层参数或对话中段；首条 system 没有对应的
    // 上游语义，部分中转会把它当普通消息甚至渲染出模板残片，必须在入站拦下。
    if (index === 0 && message.role === 'system') {
      return 'messages 的首条消息不能是 system，请改用顶层 system 字段';
    }
    if (typeof message.content !== 'string' && !Array.isArray(message.content)) {
      return '每条消息都必须包含 content 字符串或内容块数组';
    }
  }
  if (requireMaxTokens) {
    const maxTokens = body.max_tokens;
    if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > MAX_ANTHROPIC_TOKENS) {
      return `max_tokens 必须是 1 到 ${MAX_ANTHROPIC_TOKENS} 之间的整数`;
    }
  }
  return validateThinking(body, { requireMaxTokens });
}

/** 收集客户端提供的全部网关凭证；任意一个匹配聚合访问密钥即可通过。 */
export function collectGatewayTokens(headers = {}, queryToken = '') {
  const tokens = [];
  const add = (value) => {
    const text = String(value || '').trim();
    if (text && !tokens.includes(text)) tokens.push(text);
  };
  add(headers['x-api-key']);
  const authorization = String(headers.authorization || '');
  if (/^Bearer\s+/i.test(authorization)) {
    add(authorization.replace(/^Bearer\s+/i, ''));
  }
  add(headers['x-access-token']);
  add(queryToken);
  return tokens;
}

// Anthropic Messages 从 2023-06-01 起稳定提供；更早的版本值没有对应协议。
const ANTHROPIC_MIN_SUPPORTED_VERSION = '2023-06-01';

/**
 * 校验入站 anthropic-version。缺省放行（转发时按默认版本补全）；
 * 提供了但不是合法日期或早于首个稳定版本时返回错误文案。
 */
export function validateAnthropicVersionHeader(value) {
  const version = String(value ?? '').trim();
  if (!version) return '';
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(version)) {
    return 'anthropic-version 请求头必须是 YYYY-MM-DD 格式';
  }
  if (version < ANTHROPIC_MIN_SUPPORTED_VERSION) {
    return `不受支持的 anthropic-version：${version}`;
  }
  return '';
}

/** 每个网关请求生成 UUID，并写入 request-id / x-request-id 响应头。 */
export function setGatewayRequestId(res, requestId = randomUUID()) {
  const id = String(requestId || randomUUID());
  res.setHeader('request-id', id);
  res.setHeader('x-request-id', id);
  return id;
}

function resourceKey(resource) {
  if (normalizeAiAuthMode(resource.ai?.auth) === 'none') return '';
  const row = findResourceRowById(resource.id);
  if (!row?.ai_key) {
    throw new HttpError(503, `AI 模型「${resource.name}」还没有配置 API Key`);
  }
  try {
    return decryptSecret(row.ai_key);
  } catch {
    throw new HttpError(503, `AI 模型「${resource.name}」的 API Key 无法解密，请重新保存`);
  }
}

function requestHeaders(ai, apiKey, { stream, clientHeaders = {}, wire = ai?.protocol } = {}) {
  const headers = {
    accept: stream ? 'text/event-stream' : 'application/json',
    'user-agent': GATEWAY_USER_AGENT,
  };
  /*
   * 鉴权方式只保留 auto / none：none 不发送；其余（含历史 x-api-key / bearer、
   * 空值与未知值）一律按本次实际端点的协议选择，避免旧值造成显式覆盖。
   * 非 Anthropic（含无法识别的 wire）按 OpenAI 系发送 Bearer 作为防御性回退。
   */
  if (apiKey && normalizeAiAuthMode(ai?.auth) !== 'none') {
    if (wire === 'anthropic') headers['x-api-key'] = apiKey;
    else headers.authorization = `Bearer ${apiKey}`;
  }
  if (wire === 'anthropic') {
    headers['anthropic-version'] = defaultAnthropicVersion(clientHeaders['anthropic-version']);
    const beta = clientHeaders['anthropic-beta'];
    if (beta) headers['anthropic-beta'] = String(beta).slice(0, 2048);
  }
  return headers;
}

function upstreamBodyTimeoutError() {
  return new AiUpstreamError('上游响应读取超时', {
    status: 504,
    retryable: true,
  });
}

async function readLimitedText(response, limit = ERROR_BODY_LIMIT, { timeoutMs = 0 } = {}) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : 0;
  let timer = null;
  try {
    while (true) {
      let result;
      if (deadline) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw upstreamBodyTimeoutError();
        result = await new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(upstreamBodyTimeoutError()), remaining);
          if (typeof timer.unref === 'function') timer.unref();
          reader.read().then(resolve, reject);
        });
        clearTimeout(timer);
        timer = null;
      } else {
        result = await reader.read();
      }
      const { done, value } = result;
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total >= limit) {
        chunks.push(chunk.subarray(0, Math.max(0, limit - (total - chunk.length))));
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(chunk);
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    if (typeof reader.releaseLock === 'function') reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** 读取非流式上游响应，超过上限时立即中止，避免无上限占用内存。 */
export async function readResponseText(response, limit = MAX_UPSTREAM_BYTES, options = {}) {
  const text = await readLimitedText(response, limit + 1, options);
  if (Buffer.byteLength(text, 'utf8') > limit) {
    throw new AiUpstreamError(
      `上游响应超过 ${Math.round(limit / (1024 * 1024))} MB 限制`,
      {
        status: 502,
        retryable: false,
      }
    );
  }
  return text;
}

/** 派生需要从客户端可见错误中抹掉的上游地址与主机候选值。 */
function upstreamRedactValues(ai, endpointUrl = '') {
  const values = new Set();
  const add = (value) => {
    const text = String(value || '').trim();
    if (text) values.add(text);
  };
  add(String(ai?.baseUrl || '').replace(/\/+$/, ''));
  let parsed = null;
  try {
    parsed = new URL(String(endpointUrl || ai?.baseUrl || ''));
  } catch {
    parsed = null;
  }
  if (parsed) {
    add(parsed.href);
    add(parsed.origin);
    add(parsed.host);
    add(parsed.hostname);
    // assertSafeUrl 在提示文本里使用去掉方括号的 IPv6 主机名。
    add(parsed.hostname.replace(/^\[|\]$/g, ''));
  }
  // 先替换长串（完整 URL、host:port），避免短串 host 提前替换后残留端口。
  return [...values].sort((a, b) => b.length - a.length);
}

/** 转义正则元字符，确保脱敏候选只按字面量匹配。 */
function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 派生必须从上下游文本中抹掉的密钥候选。
 * 火山 v1/v3 的 Key 是 `appid|access_token`：上游回显时经常只带第二段 token，
 * 因此两段都要单独参与脱敏，不能只登记完整组合串。
 */
export function upstreamSecretCandidates(apiKey) {
  const key = String(apiKey || '');
  if (!key) return [];
  const secrets = new Set([key]);
  for (const part of key.split('|')) {
    const value = part.trim();
    if (value) secrets.add(value);
  }
  return [...secrets];
}

/**
 * 大小写不敏感地替换单个上游地址候选。
 * 主机类候选（不含 :// 与 /）按主机名标签边界匹配，避免极短主机名
 * 误伤 failure、main、chain 等普通单词；完整 URL 候选直接字面量替换。
 */
function replaceRedactValue(text, candidate) {
  const escaped = escapeRegExp(candidate);
  const pattern = candidate.includes('://') || candidate.includes('/')
    ? escaped
    : `(?<![A-Za-z0-9-])${escaped}(?![A-Za-z0-9-])`;
  return text.replace(new RegExp(pattern, 'gi'), '[redacted-upstream]');
}

/**
 * 清理上游错误文本：移除已知密钥、常见密钥格式、上游地址并截断。
 * `maxLength` 仅供服务端回包层二次脱敏时保留既有长度口径，默认仍为 300。
 */
export function sanitizeUpstreamError(text, secrets = [], redactValues = [], maxLength = 300) {
  let value = String(text || '');
  // 密钥替换保持区分大小写，避免改动既有 [redacted] 行为。
  for (const secret of secrets) {
    if (secret) value = value.split(String(secret)).join('[redacted]');
  }
  const redactions = [...new Set(
    redactValues.map((item) => String(item || '')).filter(Boolean)
  )].sort((a, b) => b.length - a.length);
  for (const item of redactions) {
    value = replaceRedactValue(value, item);
  }
  value = value
    // 火山 v1 用 `Authorization: Bearer;token`（分号，不是空格）；两种形式都覆盖。
    .replace(/Bearer\s*;\s*[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    // 只剩 `Bearer;` 没有值：避免把鉴权方案本身回显成可疑内容。
    .replace(/Bearer\s*;\s*(?=[\s"',}]|$)/gi, 'Bearer [redacted]')
    .replace(/sk-[A-Za-z0-9_-]{6,}/g, '[redacted]')
    .replace(/((?:x-api-access-key|x-api-app-id)\s*["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi, '$1[redacted]')
    .replace(/(api[_-]?key\s*["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi, '$1[redacted]')
    // app.token / token / access_token 字段：JSON 与 `key: value` 文本两种形态。
    .replace(/((?:app\.)?token\s*["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi, '$1[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  const limit = Number(maxLength) > 0 ? Number(maxLength) : 300;
  if (value.length > limit) value = `${value.slice(0, limit)}…`;
  return value || '上游请求失败';
}

/**
 * 上游状态码 → 面向网关客户端的错误。
 * - 400/422 是客户端可修正的参数错误：保留 400，并停止故障转移；
 * - 401/403/404 是网关侧的上游配置问题，对客户端统一为 502，仍允许切换模型；
 * - 429 保留限流，408/504 归为超时，其余 5xx 统一为 502。
 * 对客户端只返回通用错误，上游详情放在 detail 字段供管理端测试连接排障。
 */
function mapUpstreamFailure(status) {
  const code = Number(status);
  if (code === 400 || code === 422) {
    return {
      status: 400,
      retryable: false,
      message: `上游拒绝了请求参数（HTTP ${code}）`,
    };
  }
  if (code === 401 || code === 403 || code === 404) {
    return {
      status: 502,
      retryable: true,
      message: `AI 上游认证或接口地址配置有误（HTTP ${code}）`,
    };
  }
  if (code === 429) {
    return {
      status: 429,
      retryable: true,
      message: 'AI 上游请求过于频繁，请稍后重试（HTTP 429）',
    };
  }
  if (code === 408 || code === 504) {
    return {
      status: 504,
      retryable: true,
      message: `AI 上游请求超时（HTTP ${code}）`,
    };
  }
  return {
    status: 502,
    retryable: true,
    message: `AI 上游暂时不可用（HTTP ${code}）`,
  };
}

/**
 * 调用一个上游。只等待响应头（流式响应不设整体超时），返回原始 Response。
 * 禁止自动跟随重定向，避免把 API Key 带到未知地址。
 */
export async function fetchAiUpstream({
  ai,
  apiKey,
  body,
  stream,
  clientHeaders = {},
  signal,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
  endpoint = 'messages',
  endpointPath = '',
  method = 'POST',
  wire = ai?.protocol,
}) {
  const url = endpointPath
    ? buildAiEndpointUrl(ai.baseUrl, endpointPath)
    : buildAiEndpoint(ai.baseUrl, ai.protocol, endpoint);
  const redactValues = upstreamRedactValues(ai, url);
  await assertSafeUrl(url, { allowPrivate: Boolean(ai.allowPrivate) });

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(1000, Number(timeoutMs) || UPSTREAM_TIMEOUT_MS));
  if (typeof timer.unref === 'function') timer.unref();

  const signals = [controller.signal];
  if (signal) signals.push(signal);
  const combined = signals.length > 1 && typeof AbortSignal.any === 'function'
    ? AbortSignal.any(signals)
    : controller.signal;

  const httpMethod = String(method || 'POST').toUpperCase();
  const hasBody = httpMethod !== 'GET' && httpMethod !== 'HEAD';
  const headers = requestHeaders(ai, apiKey, { stream, clientHeaders, wire });
  if (hasBody) headers['content-type'] = 'application/json';

  let response;
  try {
    response = await fetch(url, {
      method: httpMethod,
      headers,
      body: hasBody ? JSON.stringify(body) : undefined,
      redirect: 'manual',
      signal: combined,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    if (timedOut) {
      throw new AiUpstreamError('上游接口响应超时', {
        status: 504,
        retryable: true,
      });
    }
    throw new AiUpstreamError('无法连接上游接口，请检查地址与网络', {
      status: 502,
      retryable: true,
    });
  } finally {
    clearTimeout(timer);
  }

  if (response.status >= 300 && response.status < 400) {
    await readLimitedText(response, 1024, { timeoutMs: ERROR_BODY_TIMEOUT_MS }).catch(() => '');
    throw new AiUpstreamError('上游返回重定向，请直接填写最终接口地址', {
      status: 502,
      upstreamStatus: response.status,
      retryable: true,
    });
  }

  if (!response.ok) {
    const text = await readLimitedText(response, ERROR_BODY_LIMIT, {
      timeoutMs: ERROR_BODY_TIMEOUT_MS,
    }).catch(() => '');
    const detail = sanitizeUpstreamError(text, upstreamSecretCandidates(apiKey), redactValues);
    const mapped = mapUpstreamFailure(response.status);
    throw new AiUpstreamError(mapped.message, {
      status: mapped.status,
      upstreamStatus: response.status,
      retryable: mapped.retryable,
      detail,
    });
  }

  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > MAX_UPSTREAM_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new AiUpstreamError('上游响应超过 32 MB 限制', {
      status: 502,
      upstreamStatus: response.status,
      retryable: true,
    });
  }

  return response;
}

/**
 * 非对话上游统一使用 OpenAI 风格 Bearer 鉴权；auth=none 时不发送任何鉴权头。
 * 与 requestHeaders 分开，避免影响既有对话链路（accept / content-type 语义不同）。
 */
function rawRequestHeaders(ai, apiKey, {
  contentType = '',
  accept = 'application/json',
  authorization = true,
  extraHeaders = null,
} = {}) {
  const headers = {
    accept,
    'user-agent': GATEWAY_USER_AGENT,
  };
  if (apiKey && authorization && normalizeAiAuthMode(ai?.auth) !== 'none') {
    headers.authorization = `Bearer ${apiKey}`;
  }
  if (contentType) headers['content-type'] = contentType;
  if (extraHeaders && typeof extraHeaders === 'object') {
    for (const [key, value] of Object.entries(extraHeaders)) {
      if (value === undefined || value === null || value === '') continue;
      headers[String(key).toLowerCase()] = String(value);
    }
  }
  return headers;
}

/**
 * 非对话入口保留上游 4xx 状态码，5xx 统一 502；超时类状态转 504。
 * 与对话链路的 mapUpstreamFailure 分开，满足 v3「保留上游状态码和错误体」。
 */
function nonChatUpstreamStatus(status) {
  const code = Number(status) || 0;
  if (code === 408 || code === 504) return 504;
  if (code >= 400 && code < 500) return code;
  return 502;
}

function nonChatRetryable(status) {
  const code = Number(status) || 0;
  return (
    code === 401 ||
    code === 403 ||
    code === 408 ||
    code === 429 ||
    code === 504 ||
    code >= 500
  );
}

/**
 * 非对话上游转发：支持原始字节与 multipart，不序列化 JSON。
 * 与 fetchAiUpstream 共用 SSRF / 禁止重定向 / 脱敏策略；不改动对话链路。
 */
export async function fetchAiUpstreamRaw({
  ai,
  apiKey,
  body = null,
  contentType = '',
  clientHeaders = {},
  signal,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
  endpointPath = '',
  method = 'POST',
  maxResponseBytes = MAX_UPSTREAM_BYTES,
  accept = 'application/json',
  headers: extraHeaders = null,
  authorization = true,
  authFailureHint = '',
  badGatewayStatuses = null,
  statusMap = null,
}) {
  void clientHeaders;
  const url = endpointPath
    ? buildAiEndpointUrl(ai.baseUrl, endpointPath)
    : buildAiEndpoint(ai.baseUrl, ai.protocol, 'messages');
  const redactValues = upstreamRedactValues(ai, url);
  await assertSafeUrl(url, { allowPrivate: Boolean(ai.allowPrivate) });

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(1000, Number(timeoutMs) || UPSTREAM_TIMEOUT_MS));
  if (typeof timer.unref === 'function') timer.unref();

  const signals = [controller.signal];
  if (signal) signals.push(signal);
  const combined = signals.length > 1 && typeof AbortSignal.any === 'function'
    ? AbortSignal.any(signals)
    : controller.signal;

  const httpMethod = String(method || 'POST').toUpperCase();
  const hasBody = body != null && httpMethod !== 'GET' && httpMethod !== 'HEAD';
  const headers = rawRequestHeaders(ai, apiKey, {
    contentType: hasBody ? contentType || 'application/octet-stream' : '',
    accept,
    authorization,
    extraHeaders,
  });

  let response;
  try {
    response = await fetch(url, {
      method: httpMethod,
      headers,
      body: hasBody ? body : undefined,
      redirect: 'manual',
      signal: combined,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    if (timedOut) {
      throw new AiUpstreamError('上游接口响应超时', {
        status: 504,
        retryable: true,
      });
    }
    throw new AiUpstreamError('无法连接上游接口，请检查地址与网络', {
      status: 502,
      retryable: true,
    });
  } finally {
    clearTimeout(timer);
  }

  if (response.status >= 300 && response.status < 400) {
    await readLimitedText(response, 1024, { timeoutMs: ERROR_BODY_TIMEOUT_MS }).catch(() => '');
    throw new AiUpstreamError('上游返回重定向，请直接填写最终接口地址', {
      status: 502,
      upstreamStatus: response.status,
      retryable: true,
    });
  }

  if (!response.ok) {
    const text = await readLimitedText(response, ERROR_BODY_LIMIT, {
      timeoutMs: ERROR_BODY_TIMEOUT_MS,
    }).catch(() => '');
    const detail = sanitizeUpstreamError(text, upstreamSecretCandidates(apiKey), redactValues);
    const authFailure = response.status === 401 || response.status === 403;
    const hint = authFailure && authFailureHint ? `；${authFailureHint}` : '';
    const forceBadGateway =
      Array.isArray(badGatewayStatuses) && badGatewayStatuses.includes(response.status);
    // 适配器可把上游状态映射成网关契约状态（例如 v1/v3/minimax 413/422→400）。
    const mappedStatus =
      statusMap && Object.hasOwn(statusMap, response.status)
        ? Number(statusMap[response.status]) || 502
        : forceBadGateway
          ? 502
          : nonChatUpstreamStatus(response.status);
    // 429 尽量透传上游 Retry-After；只接受单行短值，避免头注入。
    const retryAfter = String(response.headers.get('retry-after') || '').trim();
    const retryHeaders =
      mappedStatus === 429 && retryAfter && retryAfter.length <= 64 && !/[\r\n]/.test(retryAfter)
        ? { 'retry-after': retryAfter }
        : null;
    throw new AiUpstreamError(`AI 上游返回错误（HTTP ${response.status}）${hint}`, {
      status: mappedStatus,
      upstreamStatus: response.status,
      retryable: nonChatRetryable(response.status),
      detail,
      headers: retryHeaders,
    });
  }

  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > maxResponseBytes) {
    await response.body?.cancel().catch(() => {});
    const limitMb = Math.round(maxResponseBytes / (1024 * 1024));
    throw new AiUpstreamError(`上游响应超过 ${limitMb} MB 限制`, {
      status: 502,
      upstreamStatus: response.status,
      retryable: true,
    });
  }

  return response;
}

/**
 * 判断上游 400 是否由网关补的 thinking.disabled 引起。
 * Claude 5.x（Fable 5.1 / Opus 5.5 / Sonnet 5.5 等）会拒绝 disabled，
 * 此时去掉网关补的字段重试一次，避免默认兼容策略把正常请求变成 400。
 */
function isInjectedThinkingRejection(err) {
  return (
    err instanceof AiUpstreamError &&
    err.upstreamStatus === 400 &&
    /thinking/i.test(String(err.detail || ''))
  );
}

/**
 * 按聚合策略依次尝试上游；成功时返回 { response, resource }。
 * failover=false 时只尝试第一个候选。
 */
export async function requestWithFailover(aggregate, {
  body,
  stream,
  clientHeaders = {},
  signal,
  inbound = 'anthropic',
  onUpstream,
} = {}) {
  /*
   * D8：聚合级预算先于候选排序检查；未配置预算时 checkBudgetScope 立即返回
   * null，不查询计数、不改变 1.29.1 的请求路径。
   */
  const aggregateBlock = checkBudgetScope({
    scopeType: 'aggregate',
    scopeId: aggregate?.id || 0,
    name: aggregate?.name || '',
    budget: aggregate?.config?.budget,
    tokenBudget: tokenBudgetAppliesToAggregate(aggregate),
  });
  if (aggregateBlock) throw budgetHttpError(aggregateBlock);

  /*
   * 常规策略（normal）：候选严格限定为客户端 model 在聚合 modelIds 内精确同名的资源；
   * 不可用（停用 / 无 Key）直接 503、池内无同名直接 404，均在发起上游前返回。
   * failover=false 时先按当前入站过滤，再取第一个能服务该入站的同名资源。
   */
  const normal = isNormalStrategy(aggregate);
  const failover = aggregate?.config?.failover !== false;
  let list;
  if (normal) {
    const candidates = normalCandidates(
      aggregate,
      enabledAiResources(aggregate),
      body?.model,
      Date.now(),
      { inbound }
    );
    const capable = candidates.filter((resource) => selectUpstreamEndpoint(resource.ai, inbound));
    if (!capable.length) throw new HttpError(400, missingEndpointMessage(inbound));
    list = failover ? capable : capable.slice(0, 1);
  } else {
    const candidates = orderCandidates(aggregate, enabledAiResources(aggregate));
    list = failover ? candidates : candidates.slice(0, 1);
  }

  let lastError = null;
  let budgetBlock = null;
  let sawSupported = false;
  let attemptedUpstream = false;
  for (const resource of list) {
    if (signal?.aborted) throw new HttpError(499, '客户端已断开');
    const ai = resource.ai;
    const selection = selectUpstreamEndpoint(ai, inbound);
    if (!selection) continue;
    sawSupported = true;
    const { endpoint, wire } = selection;

    /*
     * 模型级预算：命中硬限额时跳过该模型；若所有候选都被预算拦住，
     * 最后返回 429（而不是 502）。warn 模式不会走到这里。
     */
    const modelBlock = checkBudgetScope({
      scopeType: 'model',
      scopeId: resource.id,
      name: resource.name,
      budget: ai.budget,
      tokenBudget: tokenBudgetAppliesToModel(resource),
    });
    if (modelBlock) {
      budgetBlock = budgetBlock || modelBlock;
      continue;
    }

    /*
     * 上游多 key：没有额外 key 时完全走 1.29.1 的单 key 路径
     * （保留 resourceKey 的解密错误文案与原有冷却行为）。
     */
    const useMultiKey =
      normalizeAiAuthMode(ai?.auth) !== 'none' && hasEnabledExtraKeys(resource.id);
    let keyEntries = [];
    if (useMultiKey) {
      keyEntries = selectUpstreamKeys(resource);
      if (!keyEntries.length) {
        // 所有 key 都在冷却：跳过该模型，交给既有故障转移。
        lastError = new AiUpstreamError(
          `AI 模型「${resource.name}」的所有上游密钥均在冷却中`,
          { status: 503, retryable: true }
        );
        continue;
      }
    } else {
      let apiKey = '';
      try {
        apiKey = resourceKey(resource);
      } catch (err) {
        lastError = err instanceof HttpError
          ? new AiUpstreamError(err.message, { status: 502, retryable: true })
          : new AiUpstreamError('无法读取上游 API Key', { status: 502, retryable: true });
        continue;
      }
      keyEntries = [{ id: 'default', key: apiKey, isDefault: true }];
    }

    let upstreamBody;
    if (inbound === 'openai') {
      upstreamBody = wire === 'openai'
        ? { ...body, model: ai.model }
        : openAiToAnthropicRequest(body, ai.model);
    } else if (inbound === 'responses' || inbound === 'responses-compact') {
      upstreamBody = { ...body, model: ai.model };
    } else {
      upstreamBody = wire === 'openai'
        ? anthropicToOpenAiRequest(body, ai.model)
        : { ...body, model: ai.model };
      // Anthropic 入站 → OpenAI 上游的流式转换路径主动补 include_usage（1.13.0
      // 协议审查 minor-1）：Anthropic 客户端协议要求 message_delta 带 usage，
      // 而 OpenAI 上游默认流式不回 usage 帧，不请求就永远采不到 token 指标。
      // OpenAI→OpenAI 透传路径不注入：纯中继，include_usage 只由客户端驱动。
      if (stream && wire === 'openai') {
        upstreamBody.stream_options = {
          ...(upstreamBody.stream_options || {}),
          include_usage: true,
        };
      }
    }
    const bodyBeforeThinking = upstreamBody;
    upstreamBody = withDefaultThinkingDisabled(upstreamBody, ai, inbound, body, wire);
    const injectedThinking = upstreamBody !== bodyBeforeThinking;

    let modelFailed = false;
    let stopAll = false;
    for (const keyEntry of keyEntries) {
      const apiKey = keyEntry.key;
      attemptedUpstream = true;
      const fetchUpstream = (requestBody) =>
        fetchAiUpstream({
          ai,
          apiKey,
          body: requestBody,
          stream,
          clientHeaders,
          signal,
          endpointPath: endpoint.path,
          method: endpoint.method,
          wire,
        });
      try {
        let response;
        try {
          response = await fetchUpstream(upstreamBody);
        } catch (err) {
          if (!injectedThinking || !isInjectedThinkingRejection(err)) throw err;
          const retryBody = { ...upstreamBody };
          delete retryBody.thinking;
          response = await fetchUpstream(retryBody);
        }
        clearCooldown(resource.id);
        if (useMultiKey) markUpstreamKeySuccess(resource.id, keyEntry);
        if (typeof onUpstream === 'function') {
          try {
            onUpstream({
              resource,
              model: ai.model,
              protocol: wire,
              endpointType: endpoint.type,
            });
          } catch {
            /* 访问日志失败不能影响网关响应 */
          }
        }
        return { response, resource, apiKey, endpoint, wire };
      } catch (err) {
        if (signal?.aborted) throw err;
        modelFailed = true;
        if (err instanceof HttpError) {
          // SSRF / DNS 阻止消息会带上配置的主机名；先脱敏再回显给网关客户端。
          lastError = new AiUpstreamError(
            sanitizeUpstreamError(err.message, [], upstreamRedactValues(ai)),
            { status: 502, retryable: true }
          );
          // 配置/地址错误与具体 key 无关，换 key 无意义；继续下一个模型。
          break;
        }
        if (err instanceof AiUpstreamError) {
          lastError = err;
          // 400/422 是客户端参数问题，换 key 或换模型都不会成功，立即停止。
          if (err.retryable === false) {
            stopAll = true;
            break;
          }
          if (useMultiKey) {
            markUpstreamKeyFailure(resource.id, keyEntry, err.upstreamStatus);
          }
          continue;
        }
        lastError = err;
        if (useMultiKey) markUpstreamKeyFailure(resource.id, keyEntry, 0);
      }
    }
    if (stopAll) break;
    if (modelFailed && !useMultiKey) {
      const status = lastError instanceof AiUpstreamError ? lastError.upstreamStatus : 0;
      markCooldown(resource.id, status);
    } else if (modelFailed && useMultiKey) {
      // 多个 key 都失败后仍按模型级冷却，避免下一请求立刻重试同一上游。
      const status = lastError instanceof AiUpstreamError ? lastError.upstreamStatus : 0;
      markCooldown(resource.id, status);
    }
  }

  if (!sawSupported && list.length) {
    throw new HttpError(400, missingEndpointMessage(inbound));
  }
  if (normal && !attemptedUpstream) {
    // 全部同名资源都没能真正发出请求（例如所有上游 Key 都在冷却、Key 读取失败）：
    // 统一按“存在但当前不可用”返回 503，不暴露其他模型名。
    if (budgetBlock) throw budgetHttpError(budgetBlock);
    throw normalModelUnavailableError(normalizeClientModel(body?.model));
  }
  if (budgetBlock && !(lastError instanceof AiUpstreamError)) {
    throw budgetHttpError(budgetBlock);
  }
  if (lastError instanceof AiUpstreamError) {
    const message = list.length > 1 && lastError.retryable !== false
      ? `所有 AI 模型上游均失败：${lastError.message}`
      : lastError.message;
    throw new AiUpstreamError(message, {
      status: lastError.status,
      upstreamStatus: lastError.upstreamStatus,
      retryable: lastError.retryable,
      detail: lastError.detail,
    });
  }
  if (budgetBlock) throw budgetHttpError(budgetBlock);
  throw new AiUpstreamError('所有 AI 模型上游均不可用', { status: 502, retryable: true });
}

/* ------------------------------------------------------------------ */
/* 非对话网关：模型解析与故障转移                                        */
/* ------------------------------------------------------------------ */

function resourceModelType(resource) {
  const ai = resource?.ai || {};
  return ai.modelType ? normalizeAiModelType(ai.modelType) : inferAiModelType(ai);
}

const NONCHAT_ENTRIES = {
  embeddings: { modelTypes: ['embedding'], endpointType: 'embeddings', label: '向量' },
  rerank: { modelTypes: ['rerank'], endpointType: 'jina-rerank', label: '重排' },
  tts: {
    modelTypes: ['tts'],
    endpointType: 'audio-speech',
    endpointTypes: ['audio-speech'],
    label: 'TTS',
  },
  asr: { modelTypes: ['asr'], endpointType: 'audio-transcription', label: 'ASR' },
  image: { modelTypes: ['image'], endpointType: 'image-generation', label: '图像' },
  video: { modelTypes: ['video'], endpointType: 'openai-video', label: '视频' },
  moderation: { modelTypes: ['moderation'], endpointType: 'moderation', label: '审核' },
};

/** 按优先级选择资源上的端点；TTS 同时接受 OpenAI 与火山 V3。 */
function findEndpointByTypes(ai, endpointTypes) {
  for (const type of endpointTypes || []) {
    const endpoint = findAiEndpoint(ai, type);
    if (endpoint) return endpoint;
  }
  return null;
}

function nonChatTypeLabel(entry) {
  return entry.modelTypes
    .map((type) => aiModelTypeInfo(type)?.short || type)
    .join('/');
}

/**
 * 非对话模型解析：normal 严格按客户端 model 匹配；first / weighted 忽略 model，
 * 只在聚合 modelIds 内按类型与端点兼容性选择。停用、无 Key、冷却语义与对话一致。
 */
export function resolveNonChatCandidates(aggregate, {
  model,
  modelTypes,
  endpointType,
  endpointTypes,
  entryLabel = '该入口',
} = {}) {
  const acceptedEndpointTypes = (Array.isArray(endpointTypes) && endpointTypes.length
    ? endpointTypes
    : [endpointType]
  ).filter(Boolean);
  const entry = { modelTypes, endpointTypes: acceptedEndpointTypes, label: entryLabel };
  const pool = orderByModelIds(aggregate, enabledAiResources(aggregate));
  const typeMatches = (resource) => modelTypes.includes(resourceModelType(resource));
  const endpointMatches = (resource) =>
    Boolean(findEndpointByTypes(resource.ai, acceptedEndpointTypes));
  const compatible = pool.filter(
    (resource) => resource.enabled && typeMatches(resource) && endpointMatches(resource)
  );
  if (!compatible.length) {
    throw new HttpError(404, `该聚合未配置${entryLabel}模型`);
  }

  if (isNormalStrategy(aggregate)) {
    const requested = normalizeClientModel(model);
    if (!requested) {
      throw new HttpError(400, 'model 必须是非空字符串', { error: { param: 'model' } });
    }
    const named = pool.filter(
      (resource) => String(resource?.ai?.model || '').trim() === requested
    );
    if (!named.length) {
      throw new HttpError(
        404,
        `模型「${clientModelLabel(requested)}」不在该聚合的模型池中`,
        { error: { code: 'model_not_found' } }
      );
    }
    const typed = named.filter(typeMatches);
    if (!typed.length) {
      throw new HttpError(
        400,
        `模型「${clientModelLabel(requested)}」不是${entryLabel}模型，该入口只接受 ${nonChatTypeLabel(entry)} 类型`
      );
    }
    const endpointReady = typed.filter(endpointMatches);
    if (!endpointReady.length) {
      throw new HttpError(
        400,
        `模型「${clientModelLabel(requested)}」未配置${entryLabel}端点（${acceptedEndpointTypes.join(' / ')}）`
      );
    }
    const eligible = endpointReady.filter(
      (resource) => resource.enabled && isAiResourceReady(resource)
    );
    if (!eligible.length) {
      throw new HttpError(503, `模型「${clientModelLabel(requested)}」当前没有可用上游`);
    }
    const now = Date.now();
    return [
      ...eligible.filter((resource) => (cooldowns.get(resource.id) || 0) <= now),
      ...eligible.filter((resource) => (cooldowns.get(resource.id) || 0) > now),
    ];
  }

  const ready = compatible.filter(isAiResourceReady);
  if (!ready.length) {
    throw new HttpError(503, '所选 AI 模型均未配置 API Key');
  }
  if (aggregate?.config?.strategy === 'first') return ready;
  const now = Date.now();
  return [
    ...weightedOrder(
      ready.filter((resource) => (cooldowns.get(resource.id) || 0) <= now),
      aggregate
    ),
    ...weightedOrder(
      ready.filter((resource) => (cooldowns.get(resource.id) || 0) > now),
      aggregate
    ),
  ];
}

/**
 * TTS 迁移未完成/不可迁移的前置判定（AC-12/AC-14）：
 * 必须在通用 Key 校验与端点过滤之前执行，否则缺 Key 的失败资源会被报成
 * 503、只有旧 volc-tts 或缺少 audio-speech 端点的失败资源会被报成 404。
 * - 只看聚合 modelIds 内启用中的 TTS 资源；
 * - normal 策略按客户端 model 精确取作用域，不命中时保持原有 400/404 语义；
 * - 作用域内还有健康候选时交给正常路由，由 failover 跳过失败资源；
 * - 否则统一 502 + tts_resource_needs_resave，0 次上游、0 计费。
 */
export function assertTtsResavePreflight(aggregate, model) {
  const pool = orderByModelIds(aggregate, enabledAiResources(aggregate)).filter(
    (resource) => resource.enabled && resourceModelType(resource) === 'tts'
  );
  if (!pool.length) return;
  let scoped = pool;
  if (isNormalStrategy(aggregate)) {
    const requested = normalizeClientModel(model);
    if (!requested) return;
    scoped = pool.filter(
      (resource) => String(resource?.ai?.model || '').trim() === requested
    );
    if (!scoped.length) return;
  }
  const failed = scoped.filter((resource) => resource?.ai?.ttsResave?.needed === true);
  if (!failed.length) return;
  const healthy = scoped.some(
    (resource) =>
      resource?.ai?.ttsResave?.needed !== true &&
      Boolean(findEndpointByTypes(resource.ai, NONCHAT_ENTRIES.tts.endpointTypes)) &&
      isAiResourceReady(resource)
  );
  if (healthy) return;
  const reasons = [
    ...new Set(failed.flatMap((resource) => resource.ai.ttsResave.reasons || [])),
  ];
  throw ttsResaveError(
    reasons.map((code) => AI_TTS_RESAVE_REASON_TEXT[code] || code).join('、')
  );
}

function resourceKeyEntries(resource) {
  const ai = resource.ai;
  const useMultiKey =
    normalizeAiAuthMode(ai?.auth) !== 'none' && hasEnabledExtraKeys(resource.id);
  if (!useMultiKey) {
    return {
      useMultiKey: false,
      keyEntries: [{ id: 'default', key: resourceKey(resource), isDefault: true }],
    };
  }
  const keyEntries = selectUpstreamKeys(resource);
  if (!keyEntries.length) {
    throw new AiUpstreamError(
      `AI 模型「${resource.name}」的所有上游密钥均在冷却中`,
      { status: 503, retryable: true }
    );
  }
  return { useMultiKey: true, keyEntries };
}

/**
 * 非对话请求的故障转移：复用聚合/模型预算、多 Key、冷却与 failover 语义；
 * 请求体按 JSON 或原始字节转发，不经过 JSON.stringify。
 */
export async function requestNonChatWithFailover(aggregate, {
  model,
  modelTypes,
  endpointType,
  endpointTypes,
  entryLabel,
  body = null,
  rawBody = null,
  prepareRawBody = null,
  prepareUpstreamRequest = null,
  processUpstreamResponse = null,
  contentType = '',
  method = 'POST',
  endpointPath = '',
  signal,
  clientHeaders = {},
  timeoutMs,
  maxResponseBytes = MAX_UPSTREAM_BYTES,
  onUpstream,
  validateResource,
  preflightCandidates = null,
  fixedResource = null,
  checkBudget = true,
} = {}) {
  const acceptedEndpointTypes = (Array.isArray(endpointTypes) && endpointTypes.length
    ? endpointTypes
    : [endpointType]
  ).filter(Boolean);
  let budgetBlock = null;
  if (checkBudget) {
    assertNonChatAggregateBudget(aggregate);
  }
  // 迁移未完成的前置判定放在预算之后、Key/端点过滤之前：预算 429 仍然优先，
  // 失败资源不会先被解析成 503/404。
  if (typeof preflightCandidates === 'function') preflightCandidates();

  let list = fixedResource
    ? [fixedResource]
    : resolveNonChatCandidates(aggregate, {
        model,
        modelTypes,
        endpointTypes: acceptedEndpointTypes,
        entryLabel,
      });
  if (!fixedResource && aggregate?.config?.failover === false) {
    list = list.slice(0, 1);
  }

  let lastError = null;
  let attemptedUpstream = false;
  for (const resource of list) {
    if (signal?.aborted) throw new HttpError(499, '客户端已断开');
    const ai = resource.ai;
    const endpoint = findEndpointByTypes(ai, acceptedEndpointTypes);
    if (!endpoint) continue;

    if (checkBudget) {
      const modelBlock = checkBudgetScope({
        scopeType: 'model',
        scopeId: resource.id,
        name: resource.name,
        budget: ai.budget,
        tokenBudget: tokenBudgetAppliesToModel(resource),
      });
      if (modelBlock) {
        budgetBlock = budgetBlock || modelBlock;
        continue;
      }
    }

    if (typeof validateResource === 'function') {
      validateResource(resource);
    }

    let keyInfo;
    try {
      keyInfo = resourceKeyEntries(resource);
    } catch (err) {
      lastError = err;
      continue;
    }

    /*
     * 原始字节入口（ASR multipart）按选中资源准备请求体：
     * first/weighted 下客户端 model 可能只是任意字符串，不能原样透传给上游；
     * JSON 入口则统一覆盖 model 为所选资源的 ai.model。
     */
    const resolvedRawBody = typeof prepareRawBody === 'function'
      ? prepareRawBody(resource)
      : rawBody;
    const upstreamBody = resolvedRawBody != null
      ? resolvedRawBody
      : body && typeof body === 'object'
        ? JSON.stringify({ ...body, model: ai.model })
        : body;

    let modelFailed = false;
    let stopAll = false;
    for (const keyEntry of keyInfo.keyEntries) {
      const apiKey = keyEntry.key;
      attemptedUpstream = true;
      const attemptStartedAt = Date.now();
      const attemptTimeoutMs = timeoutMs || UPSTREAM_TIMEOUT_MS;
      try {
        // 火山 TTS 需要按端点重建请求体与鉴权头（X-Api-Key，无 Authorization）；
        // 其他入口保持原有透传逻辑。
        const prepared = typeof prepareUpstreamRequest === 'function'
          ? prepareUpstreamRequest({ resource, endpoint, ai, apiKey })
          : null;
        const requestBody = prepared && prepared.body !== undefined
          ? prepared.body
          : upstreamBody;
        const requestContentType = prepared && prepared.contentType
          ? prepared.contentType
          : resolvedRawBody != null
            ? contentType
            : 'application/json';
        const response = await fetchAiUpstreamRaw({
          ai,
          apiKey,
          body: requestBody,
          contentType: requestContentType,
          clientHeaders,
          signal,
          timeoutMs: Math.max(1, attemptTimeoutMs - (Date.now() - attemptStartedAt)),
          maxResponseBytes,
          // 适配器可覆盖路径（Azure 的 deployment / api-version 必须拼在 URL 上）。
          endpointPath: prepared?.endpointPath || endpointPath || endpoint.path,
          method: method || endpoint.method || 'POST',
          headers: prepared?.headers || null,
          authorization: prepared ? prepared.authorization !== false : true,
          authFailureHint: prepared?.authFailureHint || '',
          badGatewayStatuses: prepared?.badGatewayStatuses || null,
          statusMap: prepared?.statusMap || null,
        });
        const result = typeof processUpstreamResponse === 'function'
          ? await processUpstreamResponse({
              response,
              resource,
              endpoint,
              ai,
              apiKey,
              signal,
              // 响应体读取与上游请求共用同一个总超时，避免只限制响应头。
              timeoutMs: Math.max(1, attemptTimeoutMs - (Date.now() - attemptStartedAt)),
            })
          : undefined;
        clearCooldown(resource.id);
        if (keyInfo.useMultiKey) markUpstreamKeySuccess(resource.id, keyEntry);
        if (typeof onUpstream === 'function') {
          try {
            onUpstream({
              resource,
              model: ai.model,
              protocol: 'openai',
              endpointType: endpoint.type,
            });
          } catch {
            /* 访问日志失败不能影响网关响应 */
          }
        }
        return { response, resource, apiKey, endpoint, upstreamBody, result };
      } catch (err) {
        if (signal?.aborted) throw err;
        modelFailed = true;
        if (err instanceof HttpError) {
          lastError = new AiUpstreamError(
            sanitizeUpstreamError(err.message, [], upstreamRedactValues(ai)),
            {
              status: 502,
              retryable: true,
              errorExtra: err.extra?.error || null,
            }
          );
          break;
        }
        if (err instanceof AiUpstreamError) {
          lastError = err;
          if (err.retryable === false) {
            stopAll = true;
            break;
          }
          if (keyInfo.useMultiKey) {
            markUpstreamKeyFailure(resource.id, keyEntry, err.upstreamStatus);
          }
          continue;
        }
        lastError = err;
        if (keyInfo.useMultiKey) markUpstreamKeyFailure(resource.id, keyEntry, 0);
      }
    }
    if (stopAll) break;
    if (modelFailed) {
      const status = lastError instanceof AiUpstreamError ? lastError.upstreamStatus : 0;
      markCooldown(resource.id, status);
    }
  }

  if (budgetBlock && !(lastError instanceof AiUpstreamError)) {
    throw budgetHttpError(budgetBlock);
  }
  if (lastError instanceof AiUpstreamError) {
    const message = list.length > 1 && lastError.retryable !== false
      ? `所有 AI 模型上游均失败：${lastError.message}`
      : lastError.message;
    throw new AiUpstreamError(message, {
      status: lastError.status,
      upstreamStatus: lastError.upstreamStatus,
      retryable: lastError.retryable,
      detail: lastError.detail,
      headers: lastError.extra?.headers || null,
      errorExtra: lastError.extra?.error || null,
    });
  }
  if (!attemptedUpstream) {
    throw new HttpError(404, `该聚合未配置${entryLabel}模型`);
  }
  if (budgetBlock) throw budgetHttpError(budgetBlock);
  throw new AiUpstreamError('所有 AI 模型上游均不可用', { status: 502, retryable: true });
}

/* ------------------------------------------------------------------ */
/* HTTP 响应                                                           */
/* ------------------------------------------------------------------ */

const SSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache, no-transform',
  connection: 'keep-alive',
  'x-accel-buffering': 'no',
};

export function anthropicErrorType(status) {
  switch (Number(status)) {
    case 400:
      return 'invalid_request_error';
    case 401:
      return 'authentication_error';
    case 403:
      return 'permission_error';
    case 404:
      return 'not_found_error';
    case 405:
      return 'invalid_request_error';
    case 413:
      return 'request_too_large';
    case 429:
      return 'rate_limit_error';
    case 503:
      return 'overloaded_error';
    case 529:
      return 'overloaded_error';
    default:
      return 'api_error';
  }
}

export function sendAnthropicError(res, status, message, headers = {}, errorExtra = null) {
  const extra = errorExtra && typeof errorExtra === 'object' ? errorExtra : {};
  if (res.headersSent) {
    if (!res.writableEnded) {
      res.write(sseEvent('error', {
        type: 'error',
        error: {
          type: anthropicErrorType(status),
          message: String(message || '请求失败'),
          ...extra,
        },
      }));
      res.end();
    }
    return;
  }
  const code = [400, 401, 403, 404, 405, 413, 429, 500, 502, 503, 504, 529].includes(Number(status))
    ? Number(status)
    : 500;
  const body = JSON.stringify({
    type: 'error',
    error: {
      type: anthropicErrorType(code),
      message: String(message || '请求失败'),
      ...extra,
    },
  });
  res.writeHead(code, {
    ...headers,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

export function openAiErrorType(status) {
  switch (Number(status)) {
    case 400:
    case 404:
    case 405:
    case 413:
    case 415:
    case 422:
      return 'invalid_request_error';
    case 401:
      return 'authentication_error';
    case 403:
      return 'permission_error';
    case 429:
      return 'rate_limit_error';
    case 500:
    case 502:
    case 503:
    case 504:
    case 529:
      return 'server_error';
    default:
      return 'api_error';
  }
}

export function sendOpenAiError(res, status, message, headers = {}, errorExtra = null) {
  const extra = errorExtra && typeof errorExtra === 'object' ? errorExtra : {};
  const body = {
    error: {
      message: String(message || '请求失败'),
      type: openAiErrorType(status),
      param: null,
      code: null,
      ...extra,
    },
  };
  if (res.headersSent) {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(body)}\n\ndata: [DONE]\n\n`);
      res.end();
    }
    return;
  }
  const code = [400, 401, 403, 404, 405, 413, 415, 422, 429, 500, 502, 503, 504, 529].includes(
    Number(status)
  )
    ? Number(status)
    : 500;
  res.writeHead(code, {
    ...headers,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

async function writeWithBackpressure(res, text) {
  if (!text || res.writableEnded || res.destroyed) return false;
  if (res.write(text)) return true;
  return new Promise((resolve) => {
    const cleanup = () => {
      res.off('drain', onDrain);
      res.off('close', onClose);
    };
    const onDrain = () => {
      cleanup();
      resolve(true);
    };
    const onClose = () => {
      cleanup();
      resolve(false);
    };
    res.on('drain', onDrain);
    res.on('close', onClose);
  });
}

const STREAM_ERROR_MESSAGE = '上游流式响应返回错误';
const SAFE_ERROR_TYPE = /^[A-Za-z0-9_.-]{1,64}$/;

function sanitizeErrorText(value, secrets, redactValues) {
  if (typeof value !== 'string' || !value.trim()) return '';
  return sanitizeUpstreamError(value, secrets, redactValues);
}

/**
 * 用允许列表重建上游错误对象。上游错误里的未识别字段（token、upstream、
 * 任意嵌套对象）不直接转发，避免它们绕过密钥与地址脱敏。
 */
function sanitizeErrorObject(error, fallbackMessage, secrets, redactValues) {
  let type = 'api_error';
  let code = '';
  let message = '';
  if (typeof error === 'string') {
    message = error;
  } else if (error && typeof error === 'object' && !Array.isArray(error)) {
    if (typeof error.type === 'string' && SAFE_ERROR_TYPE.test(error.type)) {
      const safeType = sanitizeErrorText(error.type, secrets, redactValues);
      if (SAFE_ERROR_TYPE.test(safeType)) type = safeType;
    }
    if (typeof error.code === 'string' && error.code) {
      code = sanitizeErrorText(error.code, secrets, redactValues).slice(0, 64);
    } else if (typeof error.code === 'number' && Number.isFinite(error.code)) {
      code = String(error.code);
    }
    if (typeof error.message === 'string') message = error.message;
  }
  if (!message && typeof fallbackMessage === 'string') message = fallbackMessage;
  const safe = {
    type,
    message: sanitizeErrorText(message, secrets, redactValues) || STREAM_ERROR_MESSAGE,
  };
  if (code) safe.code = code;
  return safe;
}

function genericSseErrorBlock() {
  return sseEvent('error', {
    type: 'error',
    error: { type: 'api_error', message: STREAM_ERROR_MESSAGE },
  });
}

/**
 * 对 SSE 错误块按块脱敏，其他事件尽量保持原始文本转发。
 * 兼容带 `event: error` 的块、缺少 event 行但 data 本身是错误对象的上游，
 * 以及无 event 行且不是合法 Anthropic 事件（对象且带字符串 type）的 data。
 * 没有 data 行的未知文本、正常事件中夹带的未知行不会原样转发；注释与
 * id/retry 行会脱敏后保留。
 */
export function sanitizeSseErrorBlock(block, redactValues = [], secrets = []) {
  // SSE 允许 CR、LF、CRLF 三种行终止符；先归一化再解析，
  // 避免只带 CR 的错误帧被当成无法识别的块原样透传。
  const lines = String(block).replace(/\r\n?/g, '\n').split('\n');
  const isKnownLine = (line) =>
    line.startsWith(':') || /^(event|data|id|retry):/.test(line);
  // SSE 的 event 字段只应携带裸事件名；带空格、URL 或其他内容的 event 行
  // 可能夹带上游密钥/地址，按额外行处理，重写时丢弃。
  const isSafeEventLine = (line) =>
    /^event:[ \t]*[A-Za-z0-9_.-]*[ \t]*$/.test(line);
  // 未知字段/行在规范里会被客户端忽略，但可能被上游塞入密钥或内部地址；
  // 不能原样转发。注释与 id/retry 行同样可能夹带敏感值，需要脱敏。
  const hasUnknownLine = lines.some(
    (line) => line.trim() !== '' && !isKnownLine(line)
  );
  const hasUnsafeEventLine = lines.some(
    (line) =>
      line.trim() !== '' && line.startsWith('event:') && !isSafeEventLine(line)
  );
  // 裸事件名本身也可能被塞入密钥（如 `event: sk-...`）；命中脱敏规则时
  // 即使形状合法也要重写。
  const eventLineNeedsRedaction = lines.some(
    (line) =>
      line.startsWith('event:') &&
      sanitizeUpstreamError(line, secrets, redactValues) !== line
  );
  const hasExtraLine = lines.some(
    (line) =>
      line.trim() !== '' &&
      !line.startsWith('data:') &&
      !isSafeEventLine(line)
  );
  const hasEventLine = lines.some((line) => line.startsWith('event:'));
  const errorEvent = lines.some((line) => /^event:\s*error\s*$/i.test(line));
  const data = lines
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).replace(/^ /, ''))
    .join('\n');
  const rewriteUnknownLines = (source) =>
    `${source
      .filter((line) => {
        if (line.trim() === '') return false;
        if (line.startsWith('data:')) return true;
        // 非裸事件名不保留，避免把 event 字段里的任意文本带回去。
        if (line.startsWith('event:')) return isSafeEventLine(line);
        return line.startsWith(':') || /^(id|retry):/.test(line);
      })
      .map((line) =>
        line.startsWith('data:')
          ? line
          : sanitizeUpstreamError(line, secrets, redactValues)
      )
      .join('\n')}\n\n`;
  if (!data) {
    // `event: error` 没有 data 也要让客户端看到错误；纯未知文本
    // （代理错误页、误标 text/event-stream 的 JSON 错误体等）同样不能原样回显。
    if (errorEvent || hasUnknownLine || hasUnsafeEventLine) {
      return genericSseErrorBlock();
    }
    // 只含合法字段与注释（如 keep-alive）的块：脱敏后转发。
    return `${lines
      .filter((line) => line.trim() !== '')
      .map((line) => sanitizeUpstreamError(line, secrets, redactValues))
      .join('\n')}\n\n`;
  }
  // OpenAI 风格的结束标记不是 Anthropic 事件，但也没有敏感信息，保持透传；
  // 与其他流式路径一致，任何非 error 事件下的 `[DONE]` 都按结束标记处理
  // （`event: error` + `[DONE]` 仍是矛盾形状，继续按错误降级）。
  // 同一块里夹带其他行、或 event 名本身命中脱敏规则时仍要按合法字段重建。
  if (data.trim() === '[DONE]' && !errorEvent) {
    return hasExtraLine || eventLineNeedsRedaction
      ? rewriteUnknownLines(lines)
      : null;
  }
  // 纯文本心跳（`data: ping` 等）与注释行等价，不是错误；不能因为不是 JSON
  // 就降级并中断正常流。`event: error` 仍按错误处理；event 名命中脱敏规则
  // 时同样重建，避免把密钥藏在事件名里透传。
  if (!errorEvent && isKeepAliveData(data)) {
    return hasExtraLine || eventLineNeedsRedaction
      ? rewriteUnknownLines(lines)
      : null;
  }
  let payload;
  try {
    payload = JSON.parse(data);
  } catch {
    // Anthropic 的 data 必须是 JSON；带 event 行也不例外。非 JSON 的
    // 错误页/纯文本无法安全脱敏，一律降级为通用错误，不能原样透传。
    return genericSseErrorBlock();
  }
  const plainObject = Boolean(
    payload && typeof payload === 'object' && !Array.isArray(payload)
  );
  // 标量、数组和无法识别的结构都可能夹带上游地址或密钥；即使带 event 行
  // 也不是合法 Anthropic 事件，统一降级为通用错误。
  if (!plainObject) {
    return genericSseErrorBlock();
  }
  // 与非流式 200 判定共用同一规则：error:null/false/0/"" 是正常占位，不算错误，
  // 否则正常的 message_delta 帧会被误判并中断整个流；但占位 error 同时带顶层
  // message、且没有 choices 时，与非流式一样按错误处理，避免带 type 或非 error
  // 事件名的上游把密钥和地址原样透传。
  const errorPayload =
    hasUpstreamErrorPayload(payload) || hasPlaceholderErrorWithMessage(payload);
  // Anthropic 事件总是带字符串 type；无 event 行又缺少 type 的 data
  // 无法确认用途，可能夹带上游密钥或地址，统一降级为通用错误。
  const unknownDataOnly = !hasEventLine && typeof payload.type !== 'string';
  if (!errorEvent && !errorPayload && !unknownDataOnly) {
    // 正常事件里夹带注释、id/retry 或未知行时，只保留合法字段并脱敏非 data 行，
    // data 内容保持原样；event 名命中脱敏规则时同样重写。
    return hasExtraLine || eventLineNeedsRedaction
      ? rewriteUnknownLines(lines)
      : null;
  }
  return sseEvent('error', {
    type: 'error',
    error: sanitizeErrorObject(payload.error, payload.message, secrets, redactValues),
  });
}

/**
 * 清理 OpenAI 兼容上游在 200 SSE 中推送的错误对象。
 * eventName 来自原始 `event:` 行：部分上游只发 `event: error` + `{message}`，
 * 数据本身没有 error/type 字段，仅看 chunk 无法识别。
 */
export function sanitizeOpenAiErrorChunk(chunk, redactValues = [], secrets = [], eventName = '') {
  const normalizedEvent = String(eventName || '').trim().toLowerCase();
  const isErrorEvent = normalizedEvent === 'error';
  const hasNamedEvent = normalizedEvent !== '';
  if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk)) {
    // 无 event 行的 data-only 帧按 F-02 保持纯中继；具名事件（包括 event: error）
    // 下的标量/数组无法确认语义，可能夹带上游密钥或地址，统一降级为通用错误。
    if (!isErrorEvent && !hasNamedEvent) return chunk;
    return {
      error: {
        type: 'api_error',
        message:
          (isErrorEvent && typeof chunk === 'string'
            ? sanitizeErrorText(chunk, secrets, redactValues)
            : '') || STREAM_ERROR_MESSAGE,
      },
    };
  }
  // OpenAI 标准错误块带 error；部分兼容上游只发 { type:"error", message }、
  // { object:"error", message }，或把字段放在 `event: error` 帧里。
  // error 为 null/false/"" 常见于正常 chunk 的占位字段，只有同时没有 choices、
  // 且顶层带 message 时才按错误处理，避免把正常流式数据误判成错误。
  const errorField = Object.hasOwn(chunk, 'error');
  const errorChunk =
    chunk.type === 'error' ||
    chunk.object === 'error' ||
    hasMeaningfulUpstreamError(chunk.error) ||
    (errorField &&
      !Array.isArray(chunk.choices) &&
      typeof chunk.message === 'string' &&
      chunk.message.trim() !== '');
  if (!isErrorEvent && !errorChunk) return chunk;
  if (typeof chunk.error === 'string') {
    return {
      error:
        sanitizeErrorText(chunk.error, secrets, redactValues) ||
        (typeof chunk.message === 'string'
          ? sanitizeErrorText(chunk.message, secrets, redactValues)
          : '') ||
        STREAM_ERROR_MESSAGE,
    };
  }
  if (!chunk.error && chunk.type !== 'error') {
    // `event: error` + `{message}`，或 `{error:null,message}`：整个 chunk
    // 都按不透明的错误对象处理，只保留 type/code/message 白名单字段。
    return {
      error: sanitizeErrorObject(chunk, chunk.message, secrets, redactValues),
    };
  }
  return {
    error: sanitizeErrorObject(chunk.error, chunk.message, secrets, redactValues),
  };
}

const SSE_KEEP_ALIVE_VALUES = new Set([
  'ping',
  'pong',
  'keep-alive',
  'keepalive',
  'heartbeat',
  'noop',
]);

function isKeepAliveData(data) {
  return SSE_KEEP_ALIVE_VALUES.has(String(data ?? '').trim().toLowerCase());
}

/**
 * 部分兼容上游用 `data: ping` / `data: heartbeat` 这类纯文本帧做 SSE 心跳，
 * 而不是规范的注释行（`: ping`）。心跳没有协议语义，也不是错误；如果按
 * “非 JSON data 无法转换”降级，会把一条正常流截断。`event: error` 除外，
 * 错误事件里的非 JSON data 仍按错误处理。
 */
export function isSseKeepAliveFrame(frame) {
  if (!frame || typeof frame !== 'object') return false;
  if (String(frame.event || '').trim().toLowerCase() === 'error') return false;
  return isKeepAliveData(frame.data);
}

/**
 * 上游 HTTP 200 也可能返回错误对象（Anthropic `{type:"error"}` 或
 * OpenAI `{error:{...}}`）。这类响应不能当成成功结果转发。
 */
function hasUpstreamErrorPayload(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  if (data.type === 'error' || data.object === 'error') return true;
  // error:null/false/0/""/{} 与 {code:0} 常见于正常响应的占位字段，不能当成错误。
  return hasMeaningfulUpstreamError(data.error);
}

/**
 * 非流式同协议透传前的补充判定：部分兼容上游把真正的错误写成
 * `error:null` + 顶层 `message`。只有同时没有 `choices` 且顶层 `message`
 * 非空时才判定为错误，避免误伤正常的成功响应（成功响应总带 choices/type）。
 */
function hasPlaceholderErrorWithMessage(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  if (!Object.hasOwn(data, 'error')) return false;
  if (hasMeaningfulUpstreamError(data.error)) return false;
  if (Array.isArray(data.choices)) return false;
  return typeof data.message === 'string' && data.message.trim() !== '';
}

/** 非流式成功响应可能附带 error:null 与状态 message，成功 type 优先。 */
const NON_STREAM_SUCCESS_TYPES = new Set(['message', 'completion', 'chat.completion']);

/** 非流式 JSON 响应是否应按上游错误处理。 */
function isNonStreamErrorPayload(data) {
  // 真实错误优先于成功 type：部分上游会返回 `type:"message"` 等成功类型，
  // 同时附带真实 error 对象；必须先判错，否则同协议透传会回显错误详情，
  // 跨协议转换还会把失败静默当成成功。
  if (hasUpstreamErrorPayload(data)) return true;
  if (
    data &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    typeof data.type === 'string' &&
    NON_STREAM_SUCCESS_TYPES.has(data.type)
  ) {
    return false;
  }
  return hasPlaceholderErrorWithMessage(data);
}

/** 客户端只看到通用 502，脱敏后的上游详情留给管理端排障。 */
function upstreamPayloadError(data, secrets = [], redactValues = []) {
  const raw = data?.error?.message ?? data?.error ?? data?.message ?? '上游返回错误';
  return new AiUpstreamError('AI 上游返回错误响应', {
    status: 502,
    retryable: false,
    detail: sanitizeUpstreamError(String(raw), secrets, redactValues),
  });
}

async function streamAnthropicUpstream(response, res, { signal, redactValues = [], secrets = [], metrics = null } = {}) {
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/event-stream')) {
    // 上游忽略了 stream=true，返回了普通 JSON：合成 SSE。
    const text = await readResponseText(response);
    metrics?.markFirstByte();
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      throw new AiUpstreamError('上游返回了无法解析的响应', { status: 502, retryable: false });
    }
    if (isNonStreamErrorPayload(message)) {
      throw upstreamPayloadError(message, secrets, redactValues);
    }
    metrics?.captureAnthropicUsage(message?.usage);
    metrics?.captureUpstreamModel(message?.model);
    res.writeHead(200, SSE_HEADERS);
    await writeWithBackpressure(res, anthropicMessageToSse(message));
    res.end();
    return;
  }

  res.writeHead(200, SSE_HEADERS);
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  if (!response.body) {
    await writeWithBackpressure(res, sseEvent('error', {
      type: 'error',
      error: { type: 'api_error', message: '上游没有返回响应内容' },
    }));
    res.end();
    return;
  }
  try {
    for await (const block of readSseRawBlocks(response.body)) {
      captureAnthropicSseBlock(block, metrics);
      if (signal?.aborted || res.destroyed) break;
      const safe = sanitizeSseErrorBlock(block, redactValues, secrets);
      // 中途错误帧打标（detail.stream_error，只记布尔不记报文）：sanitize 降级
      // 错误的输出必带 `event: error` 行；正常块的未知行剔除/注释脱敏改写不带，
      // 不会误标。
      if (safe && metrics && /^event:[ \t]*error[ \t]*$/im.test(safe)) {
        metrics.streamError = true;
      }
      const out = safe || `${block}\n\n`;
      if (!(await writeWithBackpressure(res, out))) break;
    }
    if (!res.writableEnded && !res.destroyed) res.end();
  } catch (err) {
    if (signal?.aborted || res.destroyed) return;
    if (!res.writableEnded) {
      await writeWithBackpressure(res, sseEvent('error', {
        type: 'error',
        error: { type: 'api_error', message: '上游流式响应中断' },
      }));
      res.end();
    }
  }
}

async function streamOpenAiUpstream(response, res, { model, requestId, inputTokens, signal, redactValues = [], secrets = [], metrics = null } = {}) {
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/event-stream')) {
    const text = await readResponseText(response);
    metrics?.markFirstByte();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new AiUpstreamError('上游返回了无法解析的响应', { status: 502, retryable: false });
    }
    if (isNonStreamErrorPayload(data)) {
      throw upstreamPayloadError(data, secrets, redactValues);
    }
    metrics?.captureOpenAiUsage(data?.usage);
    metrics?.captureUpstreamModel(data?.model);
    const message = openAiResponseToAnthropic(data, { model });
    res.writeHead(200, SSE_HEADERS);
    await writeWithBackpressure(res, anthropicMessageToSse(message));
    res.end();
    return;
  }

  if (!response.body) {
    throw new AiUpstreamError('上游没有返回响应内容', { status: 502, retryable: false });
  }
  res.writeHead(200, SSE_HEADERS);
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  const converter = new OpenAiToAnthropicStream({ model, requestId, inputTokens });
  await writeWithBackpressure(res, converter.start());

  try {
    let sawFrame = false;
    let sawDone = false;
    for await (const frame of readSseEvents(response.body, {
      withEvent: true,
      onDone: () => {
        sawDone = true;
      },
    })) {
      sawFrame = true;
      metrics?.markFirstByte();
      if (signal?.aborted || res.destroyed) break;
      let chunk;
      try {
        chunk = JSON.parse(frame.data);
      } catch {
        // `data: ping` 等纯文本心跳不是错误，跳过即可，不能截断后续正常内容。
        if (isSseKeepAliveFrame(frame)) continue;
        // 非 JSON 或空 data 的 `event: error` 不能静默丢弃，否则客户端会把中断当成正常结束。
        // 非空的非 JSON data（包括具名非 error 事件）同样无法转换，必须降级为通用错误。
        if (frame.event.toLowerCase() === 'error' || frame.data) {
          if (metrics) metrics.streamError = true;
          await writeWithBackpressure(res, converter.error('上游流式响应中断'));
          break;
        }
        continue;
      }
      // 不论错误字段是什么形状，都先经过白名单重建；普通 chunk 原样返回。
      chunk = sanitizeOpenAiErrorChunk(chunk, redactValues, secrets, frame.event);
      if (metrics) {
        // 中途错误帧打标：sanitize 后错误统一为有意义的 error 字段形状；
        // 具名 error 事件帧即使 error 被重建成空对象也按错误计。占位
        // error:null/{code:0} 的正常 chunk 不会被 hasMeaningfulUpstreamError 命中。
        if (
          frame.event.toLowerCase() === 'error' ||
          hasMeaningfulUpstreamError(chunk?.error) ||
          (typeof chunk?.error === 'string' && chunk.error.trim() !== '')
        ) {
          metrics.streamError = true;
        }
        // usage 通常在末帧，部分上游放倒数第二帧：逐帧 last-wins 采集天然覆盖两种。
        metrics.captureOpenAiUsage(chunk?.usage);
        metrics.captureUpstreamModel(chunk?.model);
      }
      const out = converter.pushChunk(chunk);
      if (out && !(await writeWithBackpressure(res, out))) break;
      if (converter.finished) break;
    }
    if (!signal?.aborted && !res.destroyed) {
      if (!sawFrame && !sawDone) {
        // 响应头声明 text/event-stream 但没有任何事件行：典型是代理把 JSON
        // 错误体误标成 SSE，不能静默结束成空成功。
        await writeWithBackpressure(res, converter.error('上游流式响应中断'));
      } else {
        await writeWithBackpressure(res, converter.finish());
      }
    }
  } catch {
    if (!signal?.aborted && !res.destroyed) {
      await writeWithBackpressure(res, converter.error('上游流式响应中断'));
    }
  } finally {
    if (!res.writableEnded && !res.destroyed) res.end();
  }
}

async function streamOpenAiPassthrough(
  response,
  res,
  { signal, redactValues = [], secrets = [], includeUsage = false, metrics = null } = {}
) {
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/event-stream')) {
    const text = await readResponseText(response);
    metrics?.markFirstByte();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new AiUpstreamError('上游返回了无法解析的响应', { status: 502, retryable: false });
    }
    if (isNonStreamErrorPayload(data)) {
      throw upstreamPayloadError(data, secrets, redactValues);
    }
    metrics?.captureOpenAiUsage(data?.usage);
    metrics?.captureUpstreamModel(data?.model);
    res.writeHead(200, SSE_HEADERS);
    await writeWithBackpressure(res, openAiCompletionToSse(data, { includeUsage }));
    res.end();
    return;
  }

  if (!response.body) {
    throw new AiUpstreamError('上游没有返回响应内容', { status: 502, retryable: false });
  }
  res.writeHead(200, SSE_HEADERS);
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  try {
    let sawFrame = false;
    let sawDone = false;
    for await (const frame of readSseEvents(response.body, {
      withEvent: true,
      onDone: () => {
        sawDone = true;
      },
    })) {
      sawFrame = true;
      metrics?.markFirstByte();
      if (signal?.aborted || res.destroyed) break;
      let chunk;
      try {
        chunk = JSON.parse(frame.data);
      } catch {
        // 心跳帧（如 `data: ping`）直接跳过，不当作截断，也不转发给客户端。
        if (isSseKeepAliveFrame(frame)) continue;
        // 空 data 的 `event: error` 要转成错误帧；非空非 JSON data 无法安全透传，
        // 也不能静默丢弃，否则客户端会把截断流当成正常结束。
        if (frame.event.toLowerCase() === 'error' || frame.data) {
          if (metrics) metrics.streamError = true;
          await writeWithBackpressure(res, `data: ${JSON.stringify({
            error: { message: '上游流式响应中断', type: 'api_error' },
          })}\n\n`);
          break;
        }
        continue;
      }
      // 透传路径也不能信任未识别的错误形状，统一先剥离未知字段。
      chunk = sanitizeOpenAiErrorChunk(chunk, redactValues, secrets, frame.event);
      if (metrics) {
        // 中途错误帧打标（判定与转换路径一致）；正常 chunk 的占位 error 不命中。
        if (
          frame.event.toLowerCase() === 'error' ||
          hasMeaningfulUpstreamError(chunk?.error) ||
          (typeof chunk?.error === 'string' && chunk.error.trim() !== '')
        ) {
          metrics.streamError = true;
        }
        // include_usage 时 usage 在末帧（部分上游在倒数第二帧），逐帧 last-wins。
        metrics.captureOpenAiUsage(chunk?.usage);
        metrics.captureUpstreamModel(chunk?.model);
      }
      if (!(await writeWithBackpressure(res, `data: ${JSON.stringify(chunk)}\n\n`))) break;
    }
    if (!signal?.aborted && !res.destroyed) {
      if (!sawFrame && !sawDone) {
        // 响应头声明 text/event-stream 但没有任何事件行：典型是代理把 JSON
        // 错误体误标成 SSE，不能只回 [DONE] 静默成空成功。
        await writeWithBackpressure(res, `data: ${JSON.stringify({
          error: { message: '上游流式响应中断', type: 'api_error' },
        })}\n\n`);
      }
      await writeWithBackpressure(res, 'data: [DONE]\n\n');
    }
  } catch {
    if (!signal?.aborted && !res.destroyed) {
      await writeWithBackpressure(res, `data: ${JSON.stringify({
        error: { message: '上游流式响应中断', type: 'server_error' },
      })}\n\ndata: [DONE]\n\n`);
    }
  } finally {
    if (!res.writableEnded && !res.destroyed) res.end();
  }
}

async function streamAnthropicToOpenAi(
  response,
  res,
  {
    model,
    inputTokens = 0,
    includeUsage = false,
    signal,
    redactValues = [],
    secrets = [],
    metrics = null,
  } = {}
) {
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/event-stream')) {
    const text = await readResponseText(response);
    metrics?.markFirstByte();
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      throw new AiUpstreamError('上游返回了无法解析的响应', { status: 502, retryable: false });
    }
    if (isNonStreamErrorPayload(message)) {
      throw upstreamPayloadError(message, secrets, redactValues);
    }
    metrics?.captureAnthropicUsage(message?.usage);
    metrics?.captureUpstreamModel(message?.model);
    const data = anthropicResponseToOpenAi(message, { model });
    res.writeHead(200, SSE_HEADERS);
    await writeWithBackpressure(res, openAiCompletionToSse(data, { includeUsage }));
    res.end();
    return;
  }

  if (!response.body) {
    throw new AiUpstreamError('上游没有返回响应内容', { status: 502, retryable: false });
  }
  res.writeHead(200, SSE_HEADERS);
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  const converter = new AnthropicToOpenAiStream({ model, inputTokens, includeUsage });
  await writeWithBackpressure(res, converter.start());

  try {
    let sawFrame = false;
    let sawDone = false;
    for await (const frame of readSseEvents(response.body, {
      withEvent: true,
      onDone: () => {
        sawDone = true;
      },
    })) {
      sawFrame = true;
      metrics?.markFirstByte();
      if (signal?.aborted || res.destroyed) break;
      let event;
      let parsed = true;
      try {
        event = JSON.parse(frame.data);
      } catch {
        parsed = false;
      }
      if (!parsed) {
        // 心跳帧（如 `data: ping`）没有协议语义，跳过即可。
        if (isSseKeepAliveFrame(frame)) continue;
        // 空 data 的 `event: error` 不能静默跳过；非空非 JSON data 无法转换，
        // 同样降级为通用错误，避免客户端把截断流当成空成功。
        if (frame.event.toLowerCase() === 'error' || frame.data) {
          if (metrics) metrics.streamError = true;
          await writeWithBackpressure(res, converter.error('上游流式响应中断'));
          break;
        }
        continue;
      }
      // Anthropic 标准错误帧带 type；个别上游只发 `event: error` + `{message}`，
      // 还有上游只发 data `{"error":{...}}` 不带 event 行和 type，都要识别。
      // 与非流式判定保持一致：error:null/false/0/"" + 顶层 message 且无 choices
      // 也算错误，避免把真实错误当成空响应正常结束。
      const isErrorFrame =
        frame.event.toLowerCase() === 'error' ||
        event?.type === 'error' ||
        hasUpstreamErrorPayload(event) ||
        hasPlaceholderErrorWithMessage(event);
      // 无 event 行且不是合法 Anthropic 事件（对象且带字符串 type）的 data
      // 无法确认用途，可能夹带上游密钥或地址，统一降级为通用错误。
      // 具名事件下的数组/标量同样不是合法 Anthropic 事件，一并不能转换。
      const plainEvent = Boolean(
        event && typeof event === 'object' && !Array.isArray(event)
      );
      const unknownDataOnly =
        !frame.event && (!plainEvent || typeof event.type !== 'string');
      if (isErrorFrame || !plainEvent || unknownDataOnly) {
        // 中途错误帧/无法转换帧的降级输出，打标进日志 detail（只记布尔）。
        if (metrics) metrics.streamError = true;
        const error = event?.error;
        let raw = '';
        if (typeof event === 'string') raw = event;
        else if (typeof error === 'string') raw = error;
        else if (error && typeof error === 'object' && !Array.isArray(error) && typeof error.message === 'string') {
          raw = error.message;
        } else if (typeof event?.message === 'string') {
          raw = event.message;
        }
        const safe = sanitizeErrorText(raw, secrets, redactValues) || STREAM_ERROR_MESSAGE;
        await writeWithBackpressure(res, converter.error(safe));
        break;
      }
      if (metrics) {
        // message_start 带 input/cache tokens 与实际模型名；message_delta 的
        // output_tokens 是累计值，last-wins。
        if (event?.type === 'message_start') {
          metrics.captureAnthropicUsage(event.message?.usage);
          metrics.captureUpstreamModel(event.message?.model);
        } else if (event?.type === 'message_delta') {
          metrics.captureAnthropicUsage(event.usage);
        }
      }
      const out = converter.pushEvent(event);
      if (out && !(await writeWithBackpressure(res, out))) break;
      if (converter.finished) break;
    }
    if (!signal?.aborted && !res.destroyed) {
      if (!sawFrame && !sawDone) {
        // 响应头声明 text/event-stream 但没有任何事件行：典型是代理把 JSON
        // 错误体误标成 SSE，不能静默结束成空成功。
        await writeWithBackpressure(res, converter.error('上游流式响应中断'));
      } else {
        await writeWithBackpressure(res, converter.finish());
      }
    }
  } catch {
    if (!signal?.aborted && !res.destroyed) {
      await writeWithBackpressure(res, converter.error('上游流式响应中断'));
    }
  } finally {
    if (!res.writableEnded && !res.destroyed) res.end();
  }
}

async function sendOpenAiNonStreaming(
  response,
  resource,
  res,
  { model, redactValues = [], secrets = [], metrics = null, upstreamWire = resource?.ai?.protocol } = {}
) {
  const text = await readResponseText(response);
  // 非流式的「首字时间」= 收到完整响应体的时点（见 db.js first_byte_ms 注释）。
  metrics?.markFirstByte();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new AiUpstreamError('上游返回了无法解析的响应', { status: 502, retryable: false });
  }
  if (isNonStreamErrorPayload(data)) {
    throw upstreamPayloadError(data, secrets, redactValues);
  }
  if (upstreamWire === 'anthropic') {
    // 转换会覆写 model 字段，实际模型名必须在转换前采集。
    metrics?.captureAnthropicUsage(data?.usage);
    metrics?.captureUpstreamModel(data?.model);
    data = anthropicResponseToOpenAi(data, { model });
  } else {
    metrics?.captureOpenAiUsage(data?.usage);
    metrics?.captureUpstreamModel(data?.model);
  }
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

async function sendNonStreaming(response, resource, res, {
  model,
  redactValues = [],
  secrets = [],
  metrics = null,
  upstreamWire = resource?.ai?.protocol,
} = {}) {
  const text = await readResponseText(response);
  // 非流式的「首字时间」= 收到完整响应体的时点（见 db.js first_byte_ms 注释）。
  metrics?.markFirstByte();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new AiUpstreamError('上游返回了无法解析的响应', { status: 502, retryable: false });
  }
  if (isNonStreamErrorPayload(data)) {
    throw upstreamPayloadError(data, secrets, redactValues);
  }
  if (upstreamWire === 'openai') {
    // 转换会覆写 model 字段，实际模型名必须在转换前采集。
    metrics?.captureOpenAiUsage(data?.usage);
    metrics?.captureUpstreamModel(data?.model);
    data = openAiResponseToAnthropic(data, { model });
  } else {
    metrics?.captureAnthropicUsage(data?.usage);
    metrics?.captureUpstreamModel(data?.model);
  }
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

/**
 * 处理 POST /cc/<slug>/v1/messages。
 * 客户端始终收到 Anthropic Messages 格式。
 */
export async function handleMessagesRequest({
  res,
  aggregate,
  body,
  clientHeaders = {},
  signal,
  onUpstream,
  onUsage,
}) {
  const validationError = validateAnthropicMessagesBody(body);
  if (validationError) {
    sendAnthropicError(res, 400, validationError);
    return;
  }
  const stream = body.stream === true;
  const metrics = createUsageMetrics({ isStream: stream, requestType: 'messages' });
  const { response, resource, apiKey, endpoint, wire } = await requestWithFailover(aggregate, {
    body,
    stream,
    clientHeaders,
    signal,
    onUpstream,
  });
  captureUpstreamRequestId(response, metrics);
  const redactValues = upstreamRedactValues(
    resource.ai,
    buildAiEndpointUrl(resource.ai.baseUrl, endpoint.path)
  );
  const secrets = apiKey ? [apiKey] : [];

  if (stream) {
    if (wire === 'openai') {
      await streamOpenAiUpstream(response, res, {
        model: resource.ai.model,
        inputTokens: estimateAnthropicTokens(body),
        signal,
        redactValues,
        secrets,
        metrics,
      });
    } else {
      await streamAnthropicUpstream(response, res, { signal, redactValues, secrets, metrics });
    }
    reportUsage(onUsage, metrics, { model: resource.ai.model });
    return;
  }

  await sendNonStreaming(response, resource, res, {
    model: resource.ai.model,
    redactValues,
    secrets,
    metrics,
    upstreamWire: wire,
  });
  reportUsage(onUsage, metrics, { model: resource.ai.model });
}

/**
 * 处理 POST /cc/<slug>/v1/chat/completions。
 * 客户端始终收到 OpenAI Chat Completions 格式；上游可以是两种协议。
 */
export async function handleChatCompletionsRequest({
  res,
  aggregate,
  body,
  clientHeaders = {},
  signal,
  onUpstream,
  onUsage,
}) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.messages) || !body.messages.length) {
    sendOpenAiError(res, 400, '请求体必须包含非空的 messages 数组');
    return;
  }
  // 常规策略必须靠客户端 model 选上游；first / weighted 仍忽略客户端 model。
  if (isNormalStrategy(aggregate) && !normalizeClientModel(body.model)) {
    sendOpenAiError(res, 400, 'model 必须是非空字符串', {}, { param: 'model' });
    return;
  }
  const stream = body.stream === true;
  const requestedModel = typeof body.model === 'string' ? body.model : '';
  // request_type 用 'chat_completions' 标识 OpenAI 入站（路径尾段 completions 单独看有歧义）。
  const metrics = createUsageMetrics({ isStream: stream, requestType: 'chat_completions' });
  const { response, resource, apiKey, endpoint, wire } = await requestWithFailover(aggregate, {
    body,
    stream,
    clientHeaders,
    signal,
    inbound: 'openai',
    onUpstream,
  });
  captureUpstreamRequestId(response, metrics);
  const ai = resource.ai;
  const model = ai.model || requestedModel;
  const redactValues = upstreamRedactValues(
    ai,
    buildAiEndpointUrl(ai.baseUrl, endpoint.path)
  );
  const secrets = apiKey ? [apiKey] : [];
  const includeUsage = body.stream_options?.include_usage === true;

  if (stream) {
    if (wire === 'openai') {
      await streamOpenAiPassthrough(response, res, {
        signal,
        redactValues,
        secrets,
        includeUsage,
        metrics,
      });
    } else {
      await streamAnthropicToOpenAi(response, res, {
        model,
        inputTokens: estimateAnthropicTokens(openAiToAnthropicRequest(body)),
        includeUsage,
        signal,
        redactValues,
        secrets,
        metrics,
      });
    }
    reportUsage(onUsage, metrics, { model });
    return;
  }

  await sendOpenAiNonStreaming(response, resource, res, {
    model,
    redactValues,
    secrets,
    metrics,
    upstreamWire: wire,
  });
  reportUsage(onUsage, metrics, { model });
}

/** 从 Responses SSE 的 response.completed 帧采集 usage。 */
function captureResponsesSseBlock(block, metrics) {
  if (!metrics) return;
  metrics.markFirstByte();
  if (!block.includes('"usage"') && !block.includes('response.completed')) return;
  const dataLine = block
    .split('\n')
    .find((line) => line.startsWith('data:'));
  if (!dataLine) return;
  try {
    const event = JSON.parse(dataLine.slice(5).trim());
    const response = event?.response && typeof event.response === 'object'
      ? event.response
      : event;
    metrics.captureResponsesUsage(response?.usage);
    metrics.captureUpstreamModel(response?.model);
  } catch {
    /* 指标采集失败不影响流转发 */
  }
}

/**
 * Responses 直通：非流式原样返回 JSON；流式原样转发 SSE，只做错误帧脱敏。
 * 上游忽略 stream=true 直接返回 JSON 时，合成一个 response.completed 帧。
 */
async function streamResponsesPassthrough(
  response,
  res,
  { signal, redactValues = [], secrets = [], metrics = null } = {}
) {
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/event-stream')) {
    const text = await readResponseText(response);
    metrics?.markFirstByte();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new AiUpstreamError('上游返回了无法解析的响应', { status: 502, retryable: false });
    }
    if (isNonStreamErrorPayload(data)) {
      throw upstreamPayloadError(data, secrets, redactValues);
    }
    metrics?.captureResponsesUsage(data?.usage);
    metrics?.captureUpstreamModel(data?.model);
    res.writeHead(200, SSE_HEADERS);
    await writeWithBackpressure(
      res,
      `event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: data })}\n\n`
    );
    res.end();
    return;
  }

  if (!response.body) {
    throw new AiUpstreamError('上游没有返回响应内容', { status: 502, retryable: false });
  }
  res.writeHead(200, SSE_HEADERS);
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  try {
    let sawFrame = false;
    for await (const block of readSseRawBlocks(response.body)) {
      sawFrame = true;
      captureResponsesSseBlock(block, metrics);
      if (signal?.aborted || res.destroyed) break;
      const safe = sanitizeSseErrorBlock(block, redactValues, secrets);
      if (!(await writeWithBackpressure(res, safe || `${block}\n\n`))) break;
    }
    if (!sawFrame && !res.destroyed) {
      await writeWithBackpressure(res, `event: error\ndata: ${JSON.stringify({
        type: 'error',
        error: { type: 'api_error', message: '上游流式响应中断' },
      })}\n\n`);
    }
    if (!res.writableEnded && !res.destroyed) res.end();
  } catch {
    if (!signal?.aborted && !res.destroyed) {
      await writeWithBackpressure(res, `event: error\ndata: ${JSON.stringify({
        type: 'error',
        error: { type: 'api_error', message: '上游流式响应中断' },
      })}\n\n`);
      res.end();
    }
  }
}

async function sendResponsesNonStreaming(
  response,
  res,
  { redactValues = [], secrets = [], metrics = null } = {}
) {
  const text = await readResponseText(response);
  metrics?.markFirstByte();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new AiUpstreamError('上游返回了无法解析的响应', { status: 502, retryable: false });
  }
  if (isNonStreamErrorPayload(data)) {
    throw upstreamPayloadError(data, secrets, redactValues);
  }
  metrics?.captureResponsesUsage(data?.usage);
  metrics?.captureUpstreamModel(data?.model);
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  // 直通原样返回，保留 Responses 的全部字段，避免网关改写带来兼容风险。
  res.end(text);
}

/**
 * 处理 POST /cc/<slug>/v1/responses 与 /v1/responses/compact。
 * 只做同端点直通：没有配置对应端点的模型不会参与本次请求。
 */
export async function handleResponsesRequest({
  res,
  aggregate,
  body,
  clientHeaders = {},
  signal,
  onUpstream,
  onUsage,
  compact = false,
}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    sendOpenAiError(res, 400, '请求体必须是 JSON 对象');
    return;
  }
  if (body.input == null) {
    sendOpenAiError(res, 400, '请求体必须包含 input 字段');
    return;
  }
  // 常规策略必须靠客户端 model 选上游；first / weighted 仍忽略客户端 model。
  if (isNormalStrategy(aggregate) && !normalizeClientModel(body.model)) {
    sendOpenAiError(res, 400, 'model 必须是非空字符串', {}, { param: 'model' });
    return;
  }
  const inbound = compact ? 'responses-compact' : 'responses';
  const stream = body.stream === true;
  const metrics = createUsageMetrics({
    isStream: stream,
    requestType: compact ? 'responses_compact' : 'responses',
  });
  const { response, resource, apiKey, endpoint } = await requestWithFailover(aggregate, {
    body,
    stream,
    clientHeaders,
    signal,
    inbound,
    onUpstream,
  });
  captureUpstreamRequestId(response, metrics);
  const redactValues = upstreamRedactValues(
    resource.ai,
    buildAiEndpointUrl(resource.ai.baseUrl, endpoint.path)
  );
  const secrets = apiKey ? [apiKey] : [];

  if (stream) {
    await streamResponsesPassthrough(response, res, {
      signal,
      redactValues,
      secrets,
      metrics,
    });
  } else {
    await sendResponsesNonStreaming(response, res, { redactValues, secrets, metrics });
  }
  reportUsage(onUsage, metrics, { model: resource.ai.model });
}

function markCountTokensUnsupported(resourceId) {
  countTokensUnsupportedUntil.set(resourceId, Date.now() + COUNT_TOKENS_NEGATIVE_TTL_MS);
}

function isCountTokensUnsupported(resourceId, now = Date.now()) {
  const until = countTokensUnsupportedUntil.get(resourceId) || 0;
  if (until > now) return true;
  if (until) countTokensUnsupportedUntil.delete(resourceId);
  return false;
}

function buildCountTokensBody(body, ai) {
  // count_tokens 只统计输入内容；去掉生成参数，避免上游按 Messages 接口校验
  // （2026-10-21 起 Anthropic 对 temperature/top_p/top_k 返回 400）。
  const upstreamBody = { ...body, model: ai.model };
  for (const key of ['max_tokens', 'stream', 'temperature', 'top_p', 'top_k']) {
    delete upstreamBody[key];
  }
  const next = withDefaultThinkingDisabled(upstreamBody, ai, 'anthropic', body, 'anthropic');
  return { body: next, injected: next !== upstreamBody };
}

function sendCountTokensResult(res, inputTokens, { estimated = false } = {}) {
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  };
  // 回退到本地字符估算时显式标记，便于客户端和日志区分精确计数与估算值。
  if (estimated) headers['x-subdeck-token-estimate'] = '1';
  res.writeHead(200, headers);
  res.end(JSON.stringify({ input_tokens: inputTokens }));
}

/**
 * 处理 POST /cc/<slug>/v1/messages/count_tokens。
 * Anthropic 上游优先转发官方 count_tokens 接口；不支持或失败时回退本地估算，
 * 并短暂记住不支持的上游，避免 Claude Code 每次计数都先等一次失败。
 */
export async function handleCountTokensRequest({
  res,
  aggregate,
  body,
  clientHeaders = {},
  signal,
  onUpstream,
  onUsage,
}) {
  const validationError = validateAnthropicMessagesBody(body, { requireMaxTokens: false });
  if (validationError) {
    sendAnthropicError(res, 400, validationError);
    return;
  }
  const metrics = createUsageMetrics({ isStream: false, requestType: 'count_tokens' });

  let candidates = [];
  const normal = isNormalStrategy(aggregate);
  if (normal) {
    try {
      // 常规策略只统计同名模型；无同名 / 全部不可用时仍回退本地估算（不返回 404）。
      candidates = normalCandidates(
        aggregate,
        enabledAiResources(aggregate),
        body.model,
        Date.now(),
        { inbound: 'anthropic' }
      );
    } catch {
      candidates = [];
    }
  } else {
    try {
      // 每次独立抽样，不共享游标；与消息请求不保证命中同一模型。
      candidates = orderCandidates(aggregate, enabledAiResources(aggregate));
    } catch {
      // 聚合暂时没有可用模型时仍返回本地估算；count_tokens 不应阻断客户端。
      candidates = [];
    }
  }
  const failover = aggregate?.config?.failover !== false;
  const anthropicEndpointOf = (resource) =>
    findAiEndpoint(resource.ai, 'anthropic');
  let list;
  if (normal) {
    // failover=false 取第一个能服务 count_tokens（Anthropic 端点）的同名资源。
    const capable = candidates.filter((resource) => anthropicEndpointOf(resource));
    list = failover ? capable : capable.slice(0, 1);
  } else {
    list = failover
      ? candidates.filter((resource) => anthropicEndpointOf(resource))
      : (candidates[0] && anthropicEndpointOf(candidates[0]) ? [candidates[0]] : []);
  }

  for (const resource of list) {
    if (signal?.aborted) return;
    if (isCountTokensUnsupported(resource.id)) continue;
    let apiKey = '';
    try {
      apiKey = resourceKey(resource);
    } catch {
      continue;
    }
    const ai = resource.ai;
    const anthropicEndpoint = anthropicEndpointOf(resource);
    const countBody = buildCountTokensBody(body, ai);
    try {
      const fetchCount = (requestBody) =>
        fetchAiUpstream({
          ai,
          apiKey,
          body: requestBody,
          stream: false,
          clientHeaders,
          signal,
          timeoutMs: COUNT_TOKENS_TIMEOUT_MS,
          endpointPath: buildCountTokensEndpointPath(anthropicEndpoint),
          // count_tokens 始终携带请求体，方法固定 POST，不跟随端点配置的 GET。
          method: 'POST',
          wire: 'anthropic',
        });
      let response;
      try {
        response = await fetchCount(countBody.body);
      } catch (err) {
        if (!countBody.injected || !isInjectedThinkingRejection(err)) throw err;
        const retryBody = { ...countBody.body };
        delete retryBody.thinking;
        response = await fetchCount(retryBody);
      }
      const text = await readResponseText(response, undefined, {
        timeoutMs: COUNT_TOKENS_TIMEOUT_MS,
      });
      metrics.markFirstByte();
      captureUpstreamRequestId(response, metrics);
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        markCountTokensUnsupported(resource.id);
        continue;
      }
      const inputTokens = data?.input_tokens;
      if (typeof inputTokens !== 'number' || !Number.isInteger(inputTokens) || inputTokens < 0) {
        markCountTokensUnsupported(resource.id);
        continue;
      }
      if (typeof onUpstream === 'function') {
        try {
          onUpstream({ resource, model: ai.model, protocol: 'anthropic' });
        } catch {
          /* 访问日志失败不能影响网关响应 */
        }
      }
      metrics.inputTokens = inputTokens;
      reportUsage(onUsage, metrics, { model: ai.model });
      sendCountTokensResult(res, inputTokens);
      return;
    } catch (err) {
      if (signal?.aborted) throw err;
      const upstreamStatus = err instanceof AiUpstreamError ? err.upstreamStatus : 0;
      if (
        upstreamStatus === 404 ||
        upstreamStatus === 405 ||
        upstreamStatus === 501 ||
        (err instanceof AiUpstreamError && err.status === 504)
      ) {
        markCountTokensUnsupported(resource.id);
      }
      // 单个上游失败不影响其他候选，全部失败时回退本地估算。
    }
  }

  // 无可用上游或全部失败：回退本地估算。估算值不写 input_tokens 列
  // （避免虚增 token 总量），只标 no_usage_from_upstream=true。
  metrics.noUsageFromUpstream = true;
  reportUsage(onUsage, metrics, { model: '' });
  sendCountTokensResult(res, estimateAnthropicTokens(body), { estimated: true });
}

/**
 * 网关模型列表：启用、已配置 Key，按上游模型名去重。
 * 同名模型的不同资源会合并 supported_endpoint_types，与 new-api 的模型
 * 列表语义一致：客户端据它判断该模型支持哪些入站端点。
 */
export function gatewayModelList(aggregate) {
  const scene = normalizeAiScene(aggregate?.config?.scene);
  const models = listAiAggregateModels(aggregate).filter(
    (item) =>
      item.enabled &&
      (item.hasKey || item.auth === 'none') &&
      // 场景外模型不出现在 /v1/models；旧聚合默认 chat，行为与 1.32.2 一致。
      aiSceneAcceptsModelType(scene, item.modelType)
  );
  const grouped = new Map();
  for (const item of models) {
    if (!item.model) continue;
    const types = item.endpointTypes?.length ? item.endpointTypes : [item.protocol];
    const existing = grouped.get(item.model);
    if (existing) {
      for (const type of types) {
        if (!existing.endpointTypes.includes(type)) existing.endpointTypes.push(type);
      }
      // 同名模型的端点合并行为不变；类型取首个，能力取并集。
      for (const capability of item.capabilities || []) {
        if (!existing.capabilities.includes(capability)) {
          existing.capabilities.push(capability);
        }
      }
      continue;
    }
    grouped.set(item.model, {
      id: item.model,
      displayName: item.name,
      endpointTypes: [...new Set(types)],
      modelType: item.modelType,
      capabilities: [...new Set(item.capabilities || [])],
    });
  }
  return [...grouped.values()].map((item) => ({
    type: 'model',
    object: 'model',
    id: item.id,
    display_name: item.displayName,
    created_at: '1970-01-01T00:00:00Z',
    created: 0,
    owned_by: 'sub-deck',
    supported_endpoint_types: item.endpointTypes,
    model_type: item.modelType,
    capabilities: item.capabilities,
  }));
}

export function sendModels(res, aggregate) {
  const data = gatewayModelList(aggregate);
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify({
    object: 'list',
    data,
    has_more: false,
    first_id: data[0]?.id ?? null,
    last_id: data[data.length - 1]?.id ?? null,
  }));
}

/** 处理 GET /cc/<slug>/v1/models/{id}，与列表共用同一份过滤与字段。 */
export function sendModel(res, aggregate, rawModelId) {
  let modelId;
  try {
    modelId = decodeURIComponent(String(rawModelId || ''));
  } catch {
    sendAnthropicError(res, 400, '模型 ID 不合法');
    return;
  }
  const model = gatewayModelList(aggregate).find((item) => item.id === modelId);
  if (!model) {
    sendAnthropicError(res, 404, '模型不存在');
    return;
  }
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(model));
}

/** 网关信息入口：按场景给出可公开访问的入口键名，路径统一挂在 /cc/<slug> 下。 */
const GATEWAY_SCENE_ENDPOINTS = {
  chat: [
    ['messages', '/v1/messages'],
    ['chat_completions', '/v1/chat/completions'],
    ['responses', '/v1/responses'],
    ['responses_compact', '/v1/responses/compact'],
    ['count_tokens', '/v1/messages/count_tokens'],
  ],
  embedding: [['embeddings', '/v1/embeddings']],
  rerank: [['rerank', '/v1/rerank']],
  speech: [
    ['audio_speech', '/v1/audio/speech'],
    ['audio_transcriptions', '/v1/audio/transcriptions'],
  ],
  image: [['images', '/v1/images/generations']],
  video: [['videos', '/v1/videos']],
  moderation: [['moderations', '/v1/moderations']],
};

export function sendGatewayInfo(res, aggregate) {
  const models = listAiAggregateModels(aggregate);
  const scene = normalizeAiScene(aggregate?.config?.scene);
  // 对外暴露三种策略：first / normal 原样返回，其余一律视为 weighted。
  const strategy =
    aggregate?.config?.strategy === 'first'
      ? 'first'
      : aggregate?.config?.strategy === 'normal'
        ? 'normal'
        : 'weighted';
  const endpoints = {};
  for (const [key, path] of GATEWAY_SCENE_ENDPOINTS[scene] || GATEWAY_SCENE_ENDPOINTS.chat) {
    endpoints[key] = `/cc/${aggregate.slug}${path}`;
  }
  // /v1/models 对所有场景都可用，保持在入口列表最后。
  endpoints.models = `/cc/${aggregate.slug}/v1/models`;
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify({
    name: aggregate.name,
    slug: aggregate.slug,
    kind: 'ai',
    scene,
    strategy,
    failover: aggregate.config?.failover !== false,
    enabled: Boolean(aggregate.enabled),
    endpoints,
    inbound_protocols:
      scene === 'chat' ? ['anthropic', 'openai', 'openai-responses'] : ['openai'],
    models,
    auth: '在请求头中提供 x-api-key、Authorization: Bearer <token> 或 X-Access-Token',
  }, null, 2));
}

/* ------------------------------------------------------------------ */
/* 非对话网关：响应透传、计费辅助与 handler                              */
/* ------------------------------------------------------------------ */

function sendJsonText(res, status, text, contentType = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'content-type': contentType || 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(text);
}

function parseJsonObject(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

/**
 * 只有成功响应才会调用；单位用量与用量估算标记都写入访问日志 detail。
 * 非对话请求一律进入计数：即使无法取得精确用量，也记录 requests/未知费用，
 * 不能静默丢弃（否则报表与预算会低估调用量）。
 */
function nonChatCostUnknown(resource, unit, quantity) {
  const pricing = resource?.ai?.pricing;
  if (pricing?.configured) {
    if (pricing.mode === 'per_request') return false;
    if (pricing.mode === 'per_unit') {
      const billingUnit = pricing.unit || aiDefaultBillingUnit(resource?.ai?.modelType || 'chat');
      // 按次兜底时永远可算，不产生未知费用。
      if (billingUnit === 'requests') return false;
      if (billingUnit !== unit) return true;
    }
  }
  return !(Number(quantity) > 0);
}

function reportNonChatUsage({
  onUsage,
  requestType,
  resource,
  model,
  payload,
  units = null,
  estimated = false,
  costUnknown = false,
}) {
  if (typeof onUsage !== 'function') return;
  const upstreamUsage = payload?.usage;
  const rawInputTokens = Number(upstreamUsage?.prompt_tokens ?? upstreamUsage?.input_tokens);
  const inputTokens = Number.isFinite(rawInputTokens) && rawInputTokens > 0
    ? Math.floor(rawInputTokens)
    : 0;
  const unitDetail = {
    ...(units && typeof units === 'object' ? units : {}),
    requests: 1,
  };
  // 非对话 token 类型（embedding/rerank/moderation）的 prompt_tokens 也进入单位用量。
  if (inputTokens > 0 && !(Number(unitDetail.tokens) > 0)) {
    unitDetail.tokens = inputTokens;
  }
  const detail = { request_type: requestType, units: unitDetail };
  if (estimated) detail.usage_estimated = true;
  if (costUnknown) detail.cost_unknown = true;
  try {
    onUsage({
      model,
      upstreamModel: typeof payload?.model === 'string'
        ? payload.model.slice(0, 120)
        : String(resource?.ai?.model || '').slice(0, 120),
      inputTokens,
      outputTokens: 0,
      isStream: false,
      firstByteMs: 0,
      detail,
      record: true,
    });
  } catch {
    /* 访问日志失败不能影响网关响应 */
  }
}

function upstreamJsonContentType(response) {
  return String(response.headers.get('content-type') || 'application/json; charset=utf-8');
}

/** 把上游二进制响应流式转发；沿用 32MB（TTS）或 512MB（视频内容）上限。 */
async function streamUpstreamBinary(response, res, {
  maxBytes,
  fallbackContentType = 'application/octet-stream',
} = {}) {
  const headers = { 'cache-control': 'no-store' };
  const contentType = response.headers.get('content-type');
  headers['content-type'] = contentType || fallbackContentType;
  const contentLength = response.headers.get('content-length');
  if (contentLength) headers['content-length'] = contentLength;
  res.writeHead(response.status || 200, headers);

  let total = 0;
  const cancel = () => {
    try {
      response.body?.cancel?.().catch(() => {});
    } catch {
      /* 已结束 */
    }
  };
  res.once('close', cancel);
  try {
    for await (const chunk of response.body) {
      const buffer = Buffer.from(chunk);
      total += buffer.length;
      if (total > maxBytes) {
        cancel();
        res.destroy();
        return;
      }
      if (!res.write(buffer)) {
        await new Promise((resolve) => res.once('drain', resolve));
      }
    }
    res.end();
  } catch {
    cancel();
    if (!res.writableEnded) res.destroy();
  }
}

async function readJsonUpstream(response) {
  const text = await readResponseText(response);
  return { text, payload: parseJsonObject(text) };
}

export async function handleEmbeddingsRequest({
  res,
  aggregate,
  body,
  clientHeaders,
  signal,
  onUpstream,
  onUsage,
}) {
  const { response, resource } = await requestNonChatWithFailover(aggregate, {
    model: body?.model,
    modelTypes: NONCHAT_ENTRIES.embeddings.modelTypes,
    endpointType: NONCHAT_ENTRIES.embeddings.endpointType,
    entryLabel: NONCHAT_ENTRIES.embeddings.label,
    body,
    contentType: 'application/json',
    timeoutMs: NONCHAT_TIMEOUTS.embeddings,
    signal,
    clientHeaders,
    onUpstream,
  });
  const { text, payload } = await readJsonUpstream(response);
  const promptTokens = Math.max(0, Number(payload?.usage?.prompt_tokens) || 0);
  reportNonChatUsage({
    onUsage,
    requestType: 'embeddings',
    resource,
    model: body?.model,
    payload,
    units: promptTokens > 0 ? { tokens: promptTokens } : null,
    estimated: promptTokens <= 0,
    costUnknown: nonChatCostUnknown(resource, 'tokens', promptTokens),
  });
  sendJsonText(res, response.status, text, upstreamJsonContentType(response));
}

export async function handleRerankRequest({
  res,
  aggregate,
  body,
  clientHeaders,
  signal,
  onUpstream,
  onUsage,
}) {
  const { response, resource } = await requestNonChatWithFailover(aggregate, {
    model: body?.model,
    modelTypes: NONCHAT_ENTRIES.rerank.modelTypes,
    endpointType: NONCHAT_ENTRIES.rerank.endpointType,
    entryLabel: NONCHAT_ENTRIES.rerank.label,
    body,
    contentType: 'application/json',
    timeoutMs: NONCHAT_TIMEOUTS.rerank,
    signal,
    clientHeaders,
    onUpstream,
  });
  const { text, payload } = await readJsonUpstream(response);
  const promptTokens = Math.max(0, Number(payload?.usage?.prompt_tokens) || 0);
  reportNonChatUsage({
    onUsage,
    requestType: 'rerank',
    resource,
    model: body?.model,
    payload,
    units: promptTokens > 0 ? { tokens: promptTokens } : null,
    estimated: promptTokens <= 0,
    costUnknown: nonChatCostUnknown(resource, 'tokens', promptTokens),
  });
  sendJsonText(res, response.status, text, upstreamJsonContentType(response));
}

function countUnicodeCodePoints(value) {
  return [...String(value ?? '')].length;
}

/** TTS 资源配置错误：上游 0 次，返回 502 且不暴露内部凭据。 */
function ttsConfigError(message) {
  return new HttpError(502, `TTS 资源配置错误：${message}`);
}

/** 迁移未完成/不可迁移：固定 502 + error.code，要求用户重新保存资源。 */
function ttsResaveError(reasonText = '') {
  const suffix = reasonText ? `：${reasonText}` : '';
  return new HttpError(
    502,
    `TTS 资源配置错误${suffix}；该 TTS 资源需要重新保存配置（tts_resource_needs_resave）`,
    { error: { code: 'tts_resource_needs_resave' } }
  );
}

function ttsTypeConfig(ai) {
  return ai?.typeConfig && typeof ai.typeConfig === 'object' && !Array.isArray(ai.typeConfig)
    ? ai.typeConfig
    : {};
}

/**
 * TTS 上游供应商：typeConfig.provider 是唯一事实来源。
 * 缺失或非法一律按“需重新保存”处理（502 + tts_resource_needs_resave），
 * 不从端点反推，也不静默降级成 openai。
 */
export function resolveTtsProvider(ai) {
  const config = ttsTypeConfig(ai);
  const provider = String(config.provider ?? '').trim().toLowerCase();
  if (!provider) throw ttsResaveError('缺少上游供应商 provider');
  if (!TTS_PROVIDER_SET.has(provider)) {
    throw ttsResaveError(`未知的上游供应商「${provider.slice(0, 32)}」`);
  }
  return provider;
}

function ttsTrimString(value, maxLength) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (!text || Array.from(text).length > maxLength || TTS_CONTROL_RE.test(text)) return '';
  return text;
}

function ttsResourceText(config, key, maxLength = 128) {
  const value = config[key];
  if (value === undefined || value === null || value === '') return '';
  const text = ttsTrimString(value, maxLength);
  if (!text) throw ttsConfigError(`${key} 不合法（不能为空、超过 ${maxLength} 字符或包含控制字符）`);
  return text;
}

function ttsResourceEnum(config, key, allowed, fallback) {
  const value = config[key];
  if (value === undefined || value === null || value === '') return fallback;
  const text = String(value).trim().toLowerCase();
  if (!allowed.includes(text)) {
    throw ttsConfigError(`${key}「${text.slice(0, 32)}」不受支持；可选：${allowed.join(' / ')}`);
  }
  return text;
}

function ttsResourceSampleRate(config) {
  const value = config.sampleRate;
  if (value === undefined || value === null || value === '') return TTS_DEFAULT_SAMPLE_RATE;
  const number = Number(value);
  if (!TTS_SAMPLE_RATES.includes(number)) {
    throw ttsConfigError(`sampleRate「${String(value).slice(0, 16)}」不受支持`);
  }
  return number;
}

function ttsResourceId(config) {
  const value = config.resourceId;
  if (value === undefined || value === null || value === '') return TTS_DEFAULT_RESOURCE_ID;
  const text = String(value).trim();
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(text)) {
    throw ttsConfigError('resourceId 只能包含字母、数字、点、下划线、短横线，最长 64 个字符');
  }
  return text;
}

function ttsAzureApiVersion(config) {
  const value = config.apiVersion;
  if (value === undefined || value === null || value === '') return TTS_DEFAULT_AZURE_API_VERSION;
  const text = String(value).trim();
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(text)) {
    throw ttsConfigError('apiVersion 格式应类似 2024-02-15-preview');
  }
  return text;
}

function ttsVolcCluster(config) {
  const value = config.cluster;
  if (value === undefined || value === null || value === '') return TTS_DEFAULT_CLUSTER;
  const text = String(value).trim();
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(text)) {
    throw ttsConfigError('cluster 只能包含字母、数字、点、下划线、短横线，最长 64 个字符');
  }
  return text;
}

function ttsV3Protocol(config) {
  const protocol = ttsResourceEnum(
    config,
    'protocol',
    ['http-chunked', 'sse'],
    TTS_DEFAULT_PROTOCOL
  );
  if (protocol !== 'http-chunked') {
    throw ttsConfigError('当前协议暂不支持，请选择 http-chunked');
  }
  return protocol;
}

function ttsV3AuthMode(config) {
  return ttsResourceEnum(
    config,
    'authMode',
    ['new-console', 'legacy'],
    TTS_DEFAULT_AUTH_MODE
  );
}

/**
 * 统一格式解析：请求 response_format 优先，其次资源 format，最后 mp3。
 * openai/azure 不再有透传例外；适配型 provider 按各自格式矩阵拒绝或映射。
 */
function ttsRequestFormat(provider, config, body) {
  let requested = '';
  if (body?.response_format !== undefined && body?.response_format !== null) {
    if (typeof body.response_format !== 'string') {
      throw new HttpError(400, 'response_format 必须是字符串');
    }
    requested = body.response_format.trim().toLowerCase();
  }
  const allowed = TTS_FORMATS_BY_PROVIDER[provider];
  // 火山 v1 的 New API 口径：未知格式按 mp3 声明，不拒绝请求。
  if (provider === 'volcengine-v1' && requested && !allowed.includes(requested)) {
    requested = 'mp3';
  }
  if (provider !== 'volcengine-v1' && requested && !allowed.includes(requested)) {
    throw new HttpError(
      400,
      `response_format「${requested.slice(0, 32)}」不受支持；该上游仅支持 ${allowed
        .map((item) => (item === 'ogg_opus' ? 'opus' : item))
        .join(' / ')}`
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

function ttsRequestSpeed(provider, body) {
  if (body?.speed === undefined || body?.speed === null) return undefined;
  // openai/azure 维持透传，由上游校验；适配型 provider 在网关侧显式校验。
  if (provider === 'openai' || provider === 'azure') return undefined;
  const speed = typeof body.speed === 'number'
    ? body.speed
    : Number(String(body.speed).trim());
  if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) {
    throw new HttpError(400, 'speed 必须是 0.5–2.0 之间的数值');
  }
  return speed;
}

function isVolcV1Voice(value) {
  return /_(mars|conversation_wvae)_bigtts$/i.test(value);
}

/**
 * 解析统一入站参数并做 provider 相关校验。
 * 客户端参数错误抛 HttpError(400)；资源配置错误抛 HttpError(502)；两者都不触达上游。
 */
export function resolveTtsRequest(resource, body) {
  const ai = resource?.ai && typeof resource.ai === 'object' ? resource.ai : {};
  const config = ttsTypeConfig(ai);
  const provider = resolveTtsProvider(ai);

  const rawInput = body?.input;
  if (typeof rawInput !== 'string' || !rawInput.trim()) {
    throw new HttpError(400, 'input 必须是非空字符串');
  }
  const characters = countUnicodeCodePoints(rawInput);
  // 所有 provider 统一 300 Unicode 码点；空/纯空白也是 400，且都在触达上游之前。
  if (characters > TTS_MAX_INPUT_CODEPOINTS) {
    throw new HttpError(
      400,
      `输入文本不能超过 ${TTS_MAX_INPUT_CODEPOINTS} 个 Unicode 码点，请分段后再试`
    );
  }

  let requestedVoice = '';
  if (body?.voice !== undefined && body?.voice !== null) {
    if (typeof body.voice !== 'string') {
      throw new HttpError(400, 'voice 必须是字符串');
    }
    requestedVoice = body.voice.trim();
    if (
      requestedVoice &&
      (Array.from(requestedVoice).length > 128 || TTS_CONTROL_RE.test(requestedVoice))
    ) {
      throw new HttpError(400, 'voice 音色不合法：不能超过 128 个字符或包含控制字符');
    }
  }
  // 旧 speaker / voices 字段彻底不再读取；只认 defaultVoice。
  const defaultVoice = ttsResourceText(config, 'defaultVoice');

  const format = ttsRequestFormat(provider, config, body);
  const speed = ttsRequestSpeed(provider, body);

  let voice = requestedVoice || defaultVoice;
  let resourceId = '';
  let authMode = '';
  let protocol = '';
  let cluster = '';
  let apiVersion = '';

  if (provider === 'volcengine-v1') {
    // 原型链查找会让 constructor/__proto__ 等音色取到非字符串；只认自有键。
    voice = Object.hasOwn(TTS_OPENAI_VOICE_MAP, voice) ? TTS_OPENAI_VOICE_MAP[voice] : voice;
    cluster = ttsVolcCluster(config);
  } else if (provider === 'volcengine-v3') {
    resourceId = ttsResourceId(config);
    authMode = ttsV3AuthMode(config);
    protocol = ttsV3Protocol(config);
    if (Object.hasOwn(TTS_OPENAI_VOICE_MAP, voice)) {
      const v2Resource =
        TTS_V3_RESOURCE_2.has(resourceId) || !/1\.0/i.test(resourceId);
      if (TTS_V3_RESOURCE_2.has(resourceId)) {
        const fallback = defaultVoice || TTS_DEFAULT_VOICE;
        if (isVolcV1Voice(fallback)) {
          throw ttsConfigError(
            '默认音色是 1.0 音色，与 seed-tts-2.0 资源不匹配；请配置 2.0 音色（例如 zh_female_xiaohe_uranus_bigtts）'
          );
        }
        voice = fallback;
      } else if (v2Resource) {
        // 未知 resource：不把 1.0 别名映射成 mars 音色，回退到默认/小何 2.0。
        voice = defaultVoice || TTS_DEFAULT_VOICE;
      } else {
        voice = TTS_OPENAI_VOICE_MAP[voice];
      }
    }
    if (!voice) voice = TTS_DEFAULT_VOICE;
  } else if (provider === 'azure') {
    apiVersion = ttsAzureApiVersion(config);
  }

  if (!voice) {
    throw new HttpError(400, '未指定 voice，且资源未配置默认音色；请在请求中传入 voice 或配置 defaultVoice');
  }

  const model = String(ai.model || '').trim() ||
    (typeof body?.model === 'string' ? body.model.trim() : '');
  if ((provider === 'azure' || provider === 'minimax') && !model) {
    throw new HttpError(
      400,
      provider === 'azure'
        ? 'model 不能为空（Azure deployment 名称）'
        : 'model 不能为空（MiniMax 需要模型名）'
    );
  }

  const effectiveFormat = format || TTS_DEFAULT_FORMAT;
  return {
    provider,
    text: rawInput,
    characters,
    voice,
    format: effectiveFormat,
    contentType: ttsContentTypeForProvider(provider, effectiveFormat),
    sampleRate:
      provider === 'volcengine-v1' || provider === 'volcengine-v3' || provider === 'minimax'
        ? ttsResourceSampleRate(config)
        : TTS_DEFAULT_SAMPLE_RATE,
    resourceId,
    authMode,
    protocol,
    cluster,
    apiVersion,
    speed,
    model,
  };
}

/** 严格 base64 解码；非法输入直接 502，避免静默截断音频。 */
function decodeTtsBase64(value, label = 'TTS 上游') {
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

function auditTtsAudioSize(label, audio, maxAudioBytes = TTS_MAX_AUDIO_BYTES) {
  if (!audio || audio.length === 0) {
    throw new AiUpstreamError(`${label} 未返回音频数据`, {
      status: 502,
      retryable: true,
      ttsAudioFailure: 'empty',
    });
  }
  if (audio.length > maxAudioBytes) {
    throw new AiUpstreamError(
      `${label} 音频超过 ${Math.round(maxAudioBytes / (1024 * 1024))} MB 限制`,
      { status: 502, retryable: true }
    );
  }
  return audio;
}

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

/**
 * 逐行解析火山 NDJSON 并完整缓冲音频。任何非法行、错误码、超限、缺结束标记
 * 或空音频都抛错，调用方不得返回部分音频。
 */
export async function collectVolcTtsAudio(response, {
  signal,
  timeoutMs = NONCHAT_TIMEOUTS.tts,
  maxAudioBytes = TTS_MAX_AUDIO_BYTES,
  maxRawBytes = TTS_MAX_RESPONSE_BYTES,
  maxLineBytes = TTS_MAX_LINE_BYTES,
} = {}) {
  if (!response?.body) {
    throw new AiUpstreamError('火山 TTS 未返回响应内容', { status: 502, retryable: true });
  }
  const reader = typeof response.body.getReader === 'function' ? response.body.getReader() : null;
  const iterator = reader ? null : response.body[Symbol.asyncIterator]?.();
  if (!reader && !iterator) {
    throw new AiUpstreamError('火山 TTS 未返回可读响应内容', { status: 502, retryable: true });
  }
  const timeoutLimit = Number(timeoutMs) > 0 ? Number(timeoutMs) : 0;
  let timer = null;
  let timedOut = false;
  const timeoutError = () =>
    new AiUpstreamError('火山 TTS 上游响应超时', {
      status: 504,
      retryable: true,
    });
  const timeoutPromise = timeoutLimit
    ? new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          // 响应体读取超时后主动取消底层流，避免连接和上游请求悬挂。
          if (reader) reader.cancel().catch(() => {});
          else iterator.return?.().catch?.(() => {});
          reject(timeoutError());
        }, timeoutLimit);
        // 超时计时器必须保持引用：响应体停滞时没有其他活动句柄，unref 会让
        // 进程提前退出而不是返回 504。
      })
    : null;
  let pending = Buffer.alloc(0);
  let rawBytes = 0;
  let audioBytes = 0;
  let sawEnd = false;
  const audioChunks = [];

  const handleLine = (line) => {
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
    if (code === VOLC_TTS_SUCCESS_CODE) sawEnd = true;
    else if (Number.isFinite(code) && code !== 0) {
      const error = volcTtsCodeError(code, String(payload.message || ''));
      if (error) throw error;
    }
    if (typeof payload.data === 'string' && payload.data.length > 0) {
      const chunk = decodeTtsBase64(payload.data, '火山 TTS');
      audioBytes += chunk.length;
      if (audioBytes > maxAudioBytes) {
        throw new AiUpstreamError(
          `火山 TTS 音频超过 ${Math.round(maxAudioBytes / (1024 * 1024))} MB 限制`,
          { status: 502, retryable: true }
        );
      }
      audioChunks.push(chunk);
    }
  };

  try {
    while (true) {
      if (signal?.aborted) throw new HttpError(499, '客户端已断开');
      const next = reader ? reader.read() : iterator.next();
      const step = timeoutPromise ? await Promise.race([next, timeoutPromise]) : await next;
      // reader.cancel() 可能让挂起的 read 先以 done=true 落地；超时标记优先。
      if (timedOut) throw timeoutError();
      if (step.done) break;
      const chunk = step.value;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      rawBytes += buffer.length;
      if (rawBytes > maxRawBytes) {
        throw new AiUpstreamError(
          `火山 TTS 响应超过 ${Math.round(maxRawBytes / (1024 * 1024))} MB 限制`,
          { status: 502, retryable: true }
        );
      }
      pending = pending.length ? Buffer.concat([pending, buffer]) : buffer;
      let newline = pending.indexOf(0x0a);
      while (newline >= 0) {
        const line = pending.subarray(0, newline);
        pending = pending.subarray(newline + 1);
        if (line.length > maxLineBytes) {
          throw new AiUpstreamError('火山 TTS 单行响应超过限制', {
            status: 502,
            retryable: true,
          });
        }
        // 兼容 \r\n。
        handleLine(line.length && line[line.length - 1] === 0x0d ? line.subarray(0, -1) : line);
        newline = pending.indexOf(0x0a);
      }
      if (pending.length > maxLineBytes) {
        throw new AiUpstreamError('火山 TTS 单行响应超过限制', {
          status: 502,
          retryable: true,
        });
      }
    }
    if (pending.length) {
      handleLine(
        pending.length && pending[pending.length - 1] === 0x0d
          ? pending.subarray(0, -1)
          : pending
      );
    }
  } catch (err) {
    if (timedOut && !(err instanceof AiUpstreamError)) throw timeoutError();
    if (err instanceof HttpError || err instanceof AiUpstreamError) throw err;
    if (signal?.aborted) throw new HttpError(499, '客户端已断开');
    throw new AiUpstreamError('火山 TTS 响应读取失败', { status: 502, retryable: true });
  } finally {
    if (timer) clearTimeout(timer);
    if (reader) {
      try {
        reader.releaseLock();
      } catch {
        /* reader 已被取消或释放 */
      }
    }
  }

  if (signal?.aborted) throw new HttpError(499, '客户端已断开');
  if (!sawEnd) {
    throw new AiUpstreamError('火山 TTS 未返回结束标记', { status: 502, retryable: true });
  }
  if (audioBytes === 0) {
    throw new AiUpstreamError('火山 TTS 未返回音频数据', {
      status: 502,
      retryable: true,
      ttsAudioFailure: 'empty',
    });
  }
  return {
    audio: Buffer.concat(audioChunks, audioBytes),
    bytes: audioBytes,
  };
}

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

function ttsAuthKey(ai, apiKey, { required = false, label = 'API Key' } = {}) {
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

function splitTtsCompositeKey(key, label) {
  const parts = String(key || '').split('|');
  if (parts.length !== 2 || !parts[0].trim() || !parts[1].trim()) {
    throw ttsConfigError(`${label} 必须为 appid|access_token 两段`);
  }
  const appid = parts[0].trim();
  const token = parts[1].trim();
  if (
    !/^[A-Za-z0-9._-]{1,128}$/.test(appid) ||
    token.length > 2048 ||
    !/^[^\s|]+$/.test(token)
  ) {
    throw ttsConfigError(`${label} 格式不正确，必须为 appid|access_token`);
  }
  return { appid, token };
}

const TTS_V1_FORMAT_MAP = {
  mp3: 'mp3',
  opus: 'ogg_opus',
  aac: 'mp3',
  flac: 'mp3',
  wav: 'wav',
  pcm: 'pcm',
};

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

/**
 * 按 provider 构造上游请求。OpenAI 入站字段只对 openai/azure 透传；
 * 适配型 provider 只发送各自协议字段，避免 model/voice 等字段泄漏。
 */
export function buildTtsUpstreamRequest({ ai, body, resolved, apiKey }) {
  const request = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  switch (resolved.provider) {
    case 'openai': {
      const out = { ...request, model: resolved.model || request.model };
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
    case 'azure': {
      const { model: _deployment, ...rest } = request;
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
    case 'volcengine-v1': {
      const key = ttsAuthKey(ai, apiKey, {
        required: true,
        label: '火山 v1 Key',
      });
      const { appid, token } = splitTtsCompositeKey(key, '火山 v1 Key');
      const encoding = TTS_V1_FORMAT_MAP[resolved.format] || 'mp3';
      const audio = {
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
    case 'volcengine-v3': {
      const key = ttsAuthKey(ai, apiKey, {
        required: true,
        label: '火山 v3 Key',
      });
      const headers = {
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
            'v3 新版控制台鉴权只接受单个 X-Api-Key；两段 Key 请把鉴权模式切到 legacy'
          );
        }
        headers['x-api-key'] = key;
      }
      const format = resolved.format === 'opus' ? 'ogg_opus' : resolved.format;
      const audioParams = {
        format,
        sample_rate: resolved.sampleRate,
      };
      if (resolved.speed !== undefined) {
        audioParams.speech_rate = Math.min(
          100,
          Math.max(-50, Math.round((resolved.speed - 1) * 100))
        );
      }
      return {
        body: JSON.stringify({
          user: { uid: 'subdeck' },
          req_params: {
            text: resolved.text,
            speaker: resolved.voice,
            audio_params: audioParams,
          },
        }),
        contentType: 'application/json',
        headers,
        authorization: false,
        authFailureHint: '上游鉴权失败，请检查资源 Key、authMode 与 Resource ID',
        statusMap: TTS_ADAPTER_STATUS_MAP,
      };
    }
    case 'minimax': {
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
    default:
      throw ttsConfigError(`未知的上游供应商「${String(resolved.provider).slice(0, 32)}」`);
  }
}

async function readTtsJson(response, label, timeoutMs) {
  const text = await readResponseText(response, TTS_MAX_RESPONSE_BYTES, { timeoutMs });
  let payload;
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
  return payload;
}

function ttsBusinessStatus(message) {
  const text = String(message || '');
  if (/余额|balance|欠费|arrear/i.test(text)) return 502;
  if (/quota|concurren|rate.?limit|qps|并发|限流|频率|配额/i.test(text)) return 429;
  if (
    /auth|unauthor|forbidden|permission|鉴权|权限|api.?key|access.?token|invalid.*token|token.*invalid/i.test(
      text
    )
  ) {
    return 502;
  }
  if (
    /text|文本|length|长度|too long|voice|音色|speaker|param|参数|format|格式|invalid|不合法|不支持/i.test(
      text
    )
  ) {
    return 400;
  }
  return 502;
}

function ttsBusinessError(label, code, message) {
  const status = ttsBusinessStatus(message);
  return new AiUpstreamError(`${label} 上游返回错误（code ${String(code).slice(0, 32)}）`, {
    status,
    retryable: status === 429 || status >= 500,
  });
}

function decodeTtsHexAudio(value, label) {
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
function ttsIsAudioContentType(value) {
  const type = String(value || '').split(';')[0].trim().toLowerCase();
  if (!type) return true;
  return type.startsWith('audio/') || type === 'application/octet-stream';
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
}) {
  if (!response?.body) {
    throw new AiUpstreamError(`${label} 未返回响应内容`, { status: 502, retryable: true });
  }
  const contentTypeHeader = String(response.headers.get('content-type') || '');
  if (!ttsIsAudioContentType(contentTypeHeader)) {
    throw new AiUpstreamError(
      `${label} 返回了非音频内容（content-type ${contentTypeHeader.slice(0, 64)}）`,
      { status: 502, retryable: true, ttsAudioFailure: 'invalid' }
    );
  }
  const reader = typeof response.body.getReader === 'function' ? response.body.getReader() : null;
  const iterator = reader ? null : response.body[Symbol.asyncIterator]?.();
  if (!reader && !iterator) {
    throw new AiUpstreamError(`${label} 未返回可读响应内容`, { status: 502, retryable: true });
  }
  const cancelBody = async () => {
    try {
      if (reader) await reader.cancel();
      else await iterator.return?.();
    } catch {
      /* 已结束或已被取消 */
    }
  };
  const timeoutLimit = Number(timeoutMs) > 0 ? Number(timeoutMs) : 0;
  let timer = null;
  let timedOut = false;
  const timeoutError = () =>
    new AiUpstreamError(`${label} 上游响应超时`, { status: 504, retryable: true });
  const timeoutPromise = timeoutLimit
    ? new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          // 响应体读取超时后主动取消底层流，避免连接和上游请求悬挂。
          void cancelBody();
          reject(timeoutError());
        }, timeoutLimit);
      })
    : null;
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      if (signal?.aborted) throw new HttpError(499, '客户端已断开');
      const next = reader ? reader.read() : iterator.next();
      const step = timeoutPromise ? await Promise.race([next, timeoutPromise]) : await next;
      // reader.cancel() 可能让挂起的 read 先以 done=true 落地；超时标记优先。
      if (timedOut) throw timeoutError();
      if (step.done) break;
      const buffer = Buffer.isBuffer(step.value) ? step.value : Buffer.from(step.value);
      total += buffer.length;
      if (total > maxAudioBytes) {
        void cancelBody();
        throw new AiUpstreamError(
          `${label} 音频超过 ${Math.round(maxAudioBytes / (1024 * 1024))} MB 限制`,
          { status: 502, retryable: true }
        );
      }
      chunks.push(buffer);
    }
  } catch (err) {
    if (timedOut && !(err instanceof AiUpstreamError)) throw timeoutError();
    if (err instanceof HttpError || err instanceof AiUpstreamError) throw err;
    if (signal?.aborted) throw new HttpError(499, '客户端已断开');
    throw new AiUpstreamError(`${label} 响应读取失败`, { status: 502, retryable: true });
  } finally {
    if (timer) clearTimeout(timer);
    if (reader) {
      try {
        reader.releaseLock();
      } catch {
        /* reader 已被取消或释放 */
      }
    }
  }

  if (signal?.aborted) throw new HttpError(499, '客户端已断开');
  if (total === 0) {
    throw new AiUpstreamError(`${label} 未返回音频数据`, {
      status: 502,
      retryable: true,
      ttsAudioFailure: 'empty',
    });
  }
  // 上游声明了长度却未按量发送时视为截断，不能把半截音频当成功并计费。
  const declared = Number(response.headers.get('content-length') || 0);
  const encoded = Boolean(response.headers.get('content-encoding'));
  if (declared > 0 && !encoded && total !== declared) {
    throw new AiUpstreamError(`${label} 响应不完整（content-length 不一致）`, {
      status: 502,
      retryable: true,
    });
  }
  return {
    kind: 'audio',
    audio: Buffer.concat(chunks, total),
    bytes: total,
    contentType: contentTypeHeader.trim() || ttsContentType(resolved?.format),
    characters: resolved?.characters ?? 0,
  };
}

/** 解析适配型 provider 的响应并完整缓冲音频；失败不返回半截音频。 */
export async function collectTtsProviderResponse({
  provider,
  response,
  resolved,
  signal,
  timeoutMs = NONCHAT_TIMEOUTS.tts,
}) {
  if (provider === 'openai' || provider === 'azure') {
    return collectTtsBinaryResponse({
      label: provider === 'azure' ? 'Azure TTS' : 'OpenAI TTS',
      response,
      resolved,
      signal,
      timeoutMs,
    });
  }
  if (provider === 'volcengine-v3') {
    const collected = await collectVolcTtsAudio(response, { signal, timeoutMs });
    return {
      kind: 'audio',
      ...collected,
      contentType: ttsContentTypeForProvider(provider, resolved.format),
      characters: resolved.characters,
    };
  }
  if (provider === 'volcengine-v1') {
    const payload = await readTtsJson(response, '火山 v1 TTS', timeoutMs);
    const code = Number(payload.code);
    if (code !== VOLC_V1_SUCCESS_CODE) {
      throw ttsBusinessError('火山 v1 TTS', code, payload.message);
    }
    const audioData = payload.data;
    if (typeof audioData !== 'string' || !audioData.trim()) {
      // 缺失/空 data 属于“空音频”，不是“解码失败”。
      throw new AiUpstreamError('火山 v1 TTS 未返回音频数据', {
        status: 502,
        retryable: true,
        ttsAudioFailure: 'empty',
      });
    }
    const audio = auditTtsAudioSize(
      '火山 v1 TTS',
      decodeTtsBase64(audioData, '火山 v1 TTS')
    );
    return {
      kind: 'audio',
      audio,
      bytes: audio.length,
      contentType: ttsContentTypeForProvider(provider, resolved.format),
      characters: resolved.characters,
    };
  }
  if (provider === 'minimax') {
    const payload = await readTtsJson(response, 'MiniMax TTS', timeoutMs);
    const baseResp = payload.base_resp;
    if (
      baseResp &&
      typeof baseResp === 'object' &&
      Number(baseResp.status_code) !== 0
    ) {
      throw ttsBusinessError(
        'MiniMax TTS',
        baseResp.status_code,
        baseResp.status_msg
      );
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
      throw new AiUpstreamError(
        'MiniMax TTS 返回了音频 URL；本期只接受 hex 音频，不返回 302',
        { status: 502, retryable: true }
      );
    }
    const usage = Number(payload.extra_info?.usage_characters);
    // 正常口径优先上游 usage_characters；入站文本上限 300 码点，
    // 上游异常放大时按该上限夹取，避免单次异常响应无限计费。
    const characters = Number.isInteger(usage) && usage > 0
      ? Math.min(usage, TTS_MAX_INPUT_CODEPOINTS)
      : resolved.characters;
    const audio = auditTtsAudioSize(
      'MiniMax TTS',
      decodeTtsHexAudio(audioValue, 'MiniMax TTS')
    );
    return {
      kind: 'audio',
      audio,
      bytes: audio.length,
      contentType: ttsContentTypeForProvider(provider, resolved.format),
      characters,
    };
  }
  throw ttsConfigError(`provider「${provider}」没有二进制响应适配器`);
}

export async function handleAudioSpeechRequest({
  res,
  aggregate,
  body,
  clientHeaders,
  signal,
  onUpstream,
  onUsage,
}) {
  const endpointTypes = NONCHAT_ENTRIES.tts.endpointTypes;
  let outcome;
  try {
    outcome = await requestNonChatWithFailover(aggregate, {
      model: body?.model,
      modelTypes: NONCHAT_ENTRIES.tts.modelTypes,
      endpointTypes,
      entryLabel: NONCHAT_ENTRIES.tts.label,
      body,
      contentType: 'application/json',
      timeoutMs: NONCHAT_TIMEOUTS.tts,
      maxResponseBytes: TTS_MAX_RESPONSE_BYTES,
      signal,
      clientHeaders,
      onUpstream,
      preflightCandidates: () => assertTtsResavePreflight(aggregate, body?.model),
      validateResource: (candidate) => {
        // 迁移未完成/配置不完整：502 + tts_resource_needs_resave，0 次上游、0 计费。
        const reasons = ttsResaveReasons(candidate.ai);
        if (reasons.length) {
          throw ttsResaveError(
            reasons.map((code) => AI_TTS_RESAVE_REASON_TEXT[code] || code).join('、')
          );
        }
        // 所有 provider 的入参校验先于上游请求：400/502 且 0 次上游调用。
        resolveTtsRequest(candidate, body);
      },
      // 五个 provider 全部走同一条适配路径；openai/azure 不再透传原始请求/响应。
      prepareUpstreamRequest: ({ resource: candidate, apiKey, ai }) => {
        const resolved = resolveTtsRequest(candidate, body);
        return buildTtsUpstreamRequest({ ai, body, resolved, apiKey });
      },
      processUpstreamResponse: ({
        response: upstream,
        resource: candidate,
        signal: abortSignal,
        timeoutMs: bodyTimeoutMs,
      }) => {
        const provider = resolveTtsProvider(candidate.ai);
        const resolved = resolveTtsRequest(candidate, body);
        return collectTtsProviderResponse({
          provider,
          response: upstream,
          resolved,
          signal: abortSignal,
          timeoutMs: bodyTimeoutMs,
        });
      },
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    // TTS 失败一律网关 OpenAI JSON；不把上游原文/detail 拼进客户端响应。
    if (err instanceof AiUpstreamError && err.detail) {
      throw new AiUpstreamError(err.message, {
        status: err.status,
        upstreamStatus: err.upstreamStatus,
        retryable: err.retryable,
        headers: err.extra?.headers || null,
        errorExtra: err.extra?.error || null,
      });
    }
    throw err;
  }

  const { resource, result } = outcome;
  if (result?.kind !== 'audio' || !result.audio || !result.bytes) {
    throw new AiUpstreamError('TTS 上游未返回完整音频', { status: 502, retryable: true });
  }
  // 客户端在音频完整产出前断开：不写响应、不计费。
  if (signal?.aborted) throw new HttpError(499, '客户端已断开');
  // 所有 provider 统一在完整音频成功产出、响应写出前计费一次。
  reportNonChatUsage({
    onUsage,
    requestType: 'audio_speech',
    resource,
    model: body?.model,
    units: { characters: result.characters },
    costUnknown: nonChatCostUnknown(resource, 'characters', result.characters),
  });
  res.writeHead(200, {
    'content-type': result.contentType || 'audio/mpeg',
    'content-length': String(result.bytes),
    'cache-control': 'no-store',
  });
  res.end(result.audio);
}

const MULTIPART_BOUNDARY_MAX = 70;
const HTTP_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
// RFC 2046 bchars：boundary 只允许这些字符，空格只能出现在中间。
const MULTIPART_BOUNDARY_RE = /^[0-9A-Za-z'()+_,\-./:=? ]+$/;

function multipartTypeError(status, message) {
  return { ok: false, status, message, boundary: '', contentType: '' };
}

/**
 * 严格解析 ASR 的 Content-Type。
 * 只接受顶层 `multipart/form-data`；boundary 必须恰好一个、非空且符合 RFC 2046 字符集；
 * 只允许 boundary/charset 两个参数，未知参数、重复参数、空白变体、引号转义、
 * 参数值内嵌 `boundary=` 等歧义一律拒绝。返回值里的 contentType 是重建后的
 * canonical 头，转发上游时必须使用它，不能使用客户端原始头。
 * 缺 boundary 返回 415（保持既有契约）；有 boundary 但存在歧义返回 400。
 */
export function parseMultipartContentType(contentType) {
  const text = String(contentType ?? '').trim();
  if (!text) {
    return multipartTypeError(415, 'ASR 上传必须使用 multipart/form-data 并携带 boundary');
  }
  const semicolon = text.indexOf(';');
  const mediaType = (semicolon < 0 ? text : text.slice(0, semicolon)).trim().toLowerCase();
  if (mediaType !== 'multipart/form-data') {
    return multipartTypeError(415, 'ASR 上传必须使用 multipart/form-data 并携带 boundary');
  }
  let rest = semicolon < 0 ? '' : text.slice(semicolon);
  let boundary = null;
  let charset = null;
  while (rest) {
    if (rest[0] !== ';') {
      return multipartTypeError(400, 'multipart Content-Type 参数格式不合法');
    }
    rest = rest.slice(1);
    if (rest.startsWith(' ')) rest = rest.slice(1);
    if (!rest) {
      return multipartTypeError(400, 'multipart Content-Type 存在空参数');
    }
    const eq = rest.indexOf('=');
    if (eq <= 0) {
      return multipartTypeError(400, 'multipart Content-Type 参数缺少等号');
    }
    const key = rest.slice(0, eq);
    if (!HTTP_TOKEN_RE.test(key)) {
      return multipartTypeError(400, 'multipart Content-Type 参数名不合法');
    }
    const lowerKey = key.toLowerCase();
    rest = rest.slice(eq + 1);
    let value;
    if (rest.startsWith('"')) {
      let end = -1;
      for (let i = 1; i < rest.length; i += 1) {
        const ch = rest[i];
        if (ch === '\\') {
          return multipartTypeError(400, 'multipart Content-Type 参数不允许转义');
        }
        if (ch === '"') {
          end = i;
          break;
        }
        if (/[\u0000-\u001f\u007f]/.test(ch)) {
          return multipartTypeError(400, 'multipart Content-Type 参数包含控制字符');
        }
      }
      if (end < 0) {
        return multipartTypeError(400, 'multipart Content-Type 参数引号未闭合');
      }
      value = rest.slice(1, end);
      rest = rest.slice(end + 1);
      if (rest && rest[0] !== ';') {
        return multipartTypeError(400, 'multipart Content-Type 参数引号后存在多余内容');
      }
    } else {
      const end = rest.indexOf(';');
      value = end < 0 ? rest : rest.slice(0, end);
      rest = end < 0 ? '' : rest.slice(end);
      if (!value || !HTTP_TOKEN_RE.test(value)) {
        return multipartTypeError(400, 'multipart Content-Type 参数值不合法');
      }
    }
    if (lowerKey === 'boundary') {
      if (boundary !== null) {
        return multipartTypeError(400, 'multipart Content-Type 中出现重复 boundary');
      }
      boundary = value;
    } else if (lowerKey === 'charset') {
      if (charset !== null) {
        return multipartTypeError(400, 'multipart Content-Type 中出现重复 charset');
      }
      if (!/^[A-Za-z0-9._-]+$/.test(value)) {
        return multipartTypeError(400, 'multipart Content-Type 的 charset 不合法');
      }
      charset = value;
    } else {
      return multipartTypeError(400, `multipart Content-Type 存在不支持的参数：${key}`);
    }
  }
  if (boundary === null) {
    return multipartTypeError(415, 'ASR 上传必须使用 multipart/form-data 并携带 boundary');
  }
  if (
    boundary.length > MULTIPART_BOUNDARY_MAX ||
    !MULTIPART_BOUNDARY_RE.test(boundary) ||
    /^ | $/.test(boundary)
  ) {
    return multipartTypeError(400, 'multipart boundary 长度或字符集不合法');
  }
  const headerBoundary = HTTP_TOKEN_RE.test(boundary) ? boundary : `"${boundary}"`;
  return {
    ok: true,
    status: 200,
    message: '',
    boundary,
    contentType: `multipart/form-data; boundary=${headerBoundary}`,
  };
}

/** 从 Content-Type 中提取 multipart boundary；没有或存在歧义则返回空字符串。 */
export function multipartBoundary(contentType) {
  const parsed = parseMultipartContentType(contentType);
  return parsed.ok ? parsed.boundary : '';
}

const MULTIPART_HEADER_LIMIT = 16 * 1024;
const MULTIPART_FIELD_VALUE_LIMIT = 8192;

/**
 * 严格解析单个 part 的 Content-Disposition。
 * 只认 `form-data` 与 `name`/`filename` 两个参数：参数名精确匹配（大小写不敏感），
 * 拒绝 `name = "model"`、未加引号、未知参数、重复参数等歧义写法。
 * 返回 null 表示该 part 头不可信，调用方必须整体拒绝请求。
 */
function parseMultipartDisposition(value) {
  const text = String(value);
  const shape = /^form-data((?:;[ ]?[A-Za-z0-9_*.-]+="[^"]*")*)$/i.exec(text);
  if (!shape) return null;
  const params = new Map();
  const paramRe = /;[ ]?([A-Za-z0-9_*.-]+)="([^"]*)"/g;
  let match;
  while ((match = paramRe.exec(text.slice('form-data'.length)))) {
    const key = match[1].toLowerCase();
    if (key !== 'name' && key !== 'filename') return null;
    if (params.has(key)) return null;
    if (/[\u0000-\u001f\u007f]/.test(match[2])) return null;
    params.set(key, match[2]);
  }
  const name = params.get('name');
  if (!name) return null;
  return {
    name,
    filename: params.has('filename') ? params.get('filename') : null,
    fileLike: params.has('filename'),
  };
}

/** 严格解析 part 头块；只读取 Content-Disposition，其他头忽略但格式必须合法。 */
function parseMultipartHeaderBlock(block) {
  const lines = block.split('\r\n');
  let disposition = null;
  for (const line of lines) {
    if (!line) return null;
    const colon = line.indexOf(':');
    if (colon <= 0) return null;
    const field = line.slice(0, colon);
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(field)) return null;
    let value = line.slice(colon + 1);
    if (/^[ \t]/.test(value)) value = value.replace(/^[ \t]+/, '');
    if (/[\u0000-\u0008\u000a-\u001f\u007f]/.test(value)) return null;
    if (field.toLowerCase() === 'content-disposition') {
      if (disposition !== null) return null;
      disposition = value.replace(/[ \t]+$/, '');
    }
  }
  if (disposition === null) return null;
  return parseMultipartDisposition(disposition);
}

/**
 * 严格扫描 multipart：要求标准 CRLF 分隔、每个 part 的 Content-Disposition 可解析。
 * 任何歧义（重复头、空白变体、未知参数、非标准 boundary）都返回 ok:false，
 * 由 ASR 入口返回 400，避免“网关与上游解析结果不一致”导致 model 绕过。
 */
function scanMultipartParts(buffer, boundary) {
  const fail = (error) => ({ ok: false, error, parts: [], boundary, closingStart: -1 });
  if (!Buffer.isBuffer(buffer) || !boundary) return fail('multipart 请求体为空或缺少 boundary');
  const delimiter = Buffer.from(`--${boundary}`);
  const marker = Buffer.from(`\r\n--${boundary}`);
  if (
    buffer.length < delimiter.length ||
    buffer.compare(delimiter, 0, delimiter.length, 0, delimiter.length) !== 0
  ) {
    return fail('multipart 请求体缺少起始 boundary');
  }
  const parts = [];
  let index = 0;
  while (index < buffer.length) {
    if (buffer.compare(delimiter, 0, delimiter.length, index, index + delimiter.length) !== 0) {
      return fail('multipart boundary 不连续');
    }
    const after = index + delimiter.length;
    if (buffer[after] === 45 && buffer[after + 1] === 45) {
      if (!parts.length) return fail('multipart 请求体没有任何 part');
      const tail = buffer.subarray(after + 2);
      if (tail.length && !/^\r\n[ \t\r\n]*$/.test(tail.toString('latin1'))) {
        return fail('multipart 结束标记后存在无法识别的数据');
      }
      return { ok: true, error: '', parts, boundary, closingStart: index };
    }
    if (buffer[after] !== 13 || buffer[after + 1] !== 10) {
      return fail('multipart boundary 后缺少 CRLF');
    }
    const partStart = after + 2;
    const headerEnd = buffer.indexOf('\r\n\r\n', partStart);
    if (headerEnd < 0 || headerEnd - partStart > MULTIPART_HEADER_LIMIT) {
      return fail('multipart part 头缺失或过长');
    }
    const parsed = parseMultipartHeaderBlock(buffer.toString('utf8', partStart, headerEnd));
    if (!parsed) return fail('multipart part 头不合法或存在歧义');
    let next = buffer.indexOf(marker, headerEnd + 4);
    while (next >= 0) {
      const follow = next + marker.length;
      const isPartEnd = buffer[follow] === 13 && buffer[follow + 1] === 10;
      const isClose = buffer[follow] === 45 && buffer[follow + 1] === 45;
      if (isPartEnd || isClose) break;
      next = buffer.indexOf(marker, next + 1);
    }
    if (next < 0) return fail('multipart 请求体缺少结束 boundary');
    parts.push({ ...parsed, valueStart: headerEnd + 4, valueEnd: next });
    index = next + 2;
  }
  return fail('multipart 请求体缺少结束 boundary');
}

/**
 * 判断字段名是否是 `model` 的大小写/空白/百分号编码变体。
 * 标准 multipart 不归一字段名，但不同上游可能 trim/小写/解码；为避免再次出现
 * “本地一个 model、上游另一个 model”，这类变体一律拒绝，而不是当作普通字段。
 */
function isAmbiguousModelFieldName(name) {
  if (name === 'model') return false;
  let decoded = name;
  try {
    decoded = decodeURIComponent(name);
  } catch {
    /* 非法编码按原文比较 */
  }
  return decoded.trim().toLowerCase() === 'model';
}

/**
 * ASR 入口专用：严格解析并拒绝一切歧义；返回全部 part 与 model 字段列表。
 * 重复 model（含 file-like/普通混合）由调用方统一返回 400。
 */
export function analyzeAsrMultipart(buffer, boundary) {
  const scanned = scanMultipartParts(buffer, boundary);
  if (!scanned.ok) throw new HttpError(400, `multipart 请求体不合法：${scanned.error}`);
  for (const part of scanned.parts) {
    if (isAmbiguousModelFieldName(part.name)) {
      throw new HttpError(400, 'multipart 中存在 model 字段的大小写/空白/编码变体，无法确定路由模型');
    }
  }
  const modelParts = scanned.parts.filter((part) => part.name === 'model');
  return { ...scanned, modelParts };
}

/**
 * 只解析 multipart 的文本字段用于路由；文件部分不读取、不重建。
 * 返回值只包含需要的小字段，音频字节不进入日志或数据库。
 */
export function extractMultipartFields(buffer, boundary, names = ['model']) {
  const scanned = scanMultipartParts(buffer, boundary);
  if (!scanned.ok) return {};
  const wanted = new Set(names);
  const fields = {};
  for (const part of scanned.parts) {
    if (part.fileLike || !wanted.has(part.name)) continue;
    if (part.valueEnd - part.valueStart > MULTIPART_FIELD_VALUE_LIMIT) continue;
    fields[part.name] = buffer.toString('utf8', part.valueStart, part.valueEnd);
  }
  return fields;
}

/**
 * 返回同名字段的全部值（含重复项与 file-like 混合项）。路由前用它拒绝重复 model，
 * 避免“网关只统计文本字段、上游却看到更多 model”的解析差异。
 */
export function multipartFieldValues(buffer, boundary, name = 'model') {
  const scanned = scanMultipartParts(buffer, boundary);
  if (!scanned.ok) return [];
  return scanned.parts
    .filter((part) => part.name === name)
    .map((part) =>
      buffer.toString(
        'utf8',
        part.valueStart,
        Math.min(part.valueEnd, part.valueStart + MULTIPART_FIELD_VALUE_LIMIT)
      )
    );
}

/**
 * 原位改写 multipart 文本字段：只替换该字段的值，boundary、文件字节和
 * 其他字段保持原样。重复字段或 file-like 字段不改写，由调用方拒绝。
 */
export function rewriteMultipartField(buffer, boundary, name, value) {
  const scanned = scanMultipartParts(buffer, boundary);
  if (!scanned.ok) return { body: buffer, changed: false, duplicates: 0 };
  const ranges = scanned.parts.filter((part) => part.name === name && !part.fileLike);
  if (!ranges.length) return { body: buffer, changed: false, duplicates: 0 };
  if (ranges.length > 1) return { body: buffer, changed: false, duplicates: ranges.length };
  const text = String(value ?? '');
  if (!text || /[\u0000-\u001f\u007f]/.test(text)) {
    return { body: buffer, changed: false, duplicates: 1 };
  }
  const [{ valueStart, valueEnd }] = ranges;
  const replacement = Buffer.from(text, 'utf8');
  if (
    replacement.length === valueEnd - valueStart &&
    buffer.compare(replacement, 0, replacement.length, valueStart, valueEnd) === 0
  ) {
    return { body: buffer, changed: false, duplicates: 1 };
  }
  return {
    body: Buffer.concat([
      buffer.subarray(0, valueStart),
      replacement,
      buffer.subarray(valueEnd),
    ]),
    changed: true,
    duplicates: 1,
  };
}

/**
 * ASR 转发前的 model 处理：有 model 字段就原位改写，没有就在结束 boundary 前
 * 注入新的 model part；文件字节与 boundary 不变。上游模型名必须非空且不含控制字符。
 */
function applyAsrModelField(buffer, multipart, upstreamModel) {
  const value = String(upstreamModel ?? '').trim();
  if (!value || /[\u0000-\u001f\u007f]/.test(value)) return buffer;
  if (multipart.modelParts.length === 1) {
    const [{ valueStart, valueEnd }] = multipart.modelParts;
    const replacement = Buffer.from(value, 'utf8');
    if (
      replacement.length === valueEnd - valueStart &&
      buffer.compare(replacement, 0, replacement.length, valueStart, valueEnd) === 0
    ) {
      return buffer;
    }
    return Buffer.concat([
      buffer.subarray(0, valueStart),
      replacement,
      buffer.subarray(valueEnd),
    ]);
  }
  if (multipart.modelParts.length !== 0) return buffer;
  // closingStart 前是两个字节 CRLF；在此处插入新 part，保留原结束 boundary。
  const insertAt = multipart.closingStart - 2;
  if (insertAt < 0) return buffer;
  const insert = Buffer.from(
    `\r\n--${multipart.boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${value}`
  );
  return Buffer.concat([buffer.subarray(0, insertAt), insert, buffer.subarray(insertAt)]);
}

/**
 * 取 multipart 中第一个文件部分的字节视图，仅用于本地读取媒体头（如 WAV 时长）。
 * 不复制、不落盘、不记录；调用方不得把返回值写入日志或数据库。
 */
export function extractMultipartFileBuffer(buffer, boundary) {
  const scanned = scanMultipartParts(buffer, boundary);
  if (!scanned.ok) return null;
  const file = scanned.parts.find((part) => part.fileLike);
  return file ? buffer.subarray(file.valueStart, file.valueEnd) : null;
}

/** 读取 WAV 头得到精确时长；非法、头字段不自洽或超出可信范围返回 0。 */
export function estimateWavSeconds(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 44) return 0;
  if (buffer.toString('ascii', 0, 4) !== 'RIFF') return 0;
  if (buffer.toString('ascii', 8, 12) !== 'WAVE') return 0;
  let offset = 12;
  let fmt = null;
  let dataSize = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= buffer.length) {
      fmt = {
        audioFormat: buffer.readUInt16LE(body),
        channels: buffer.readUInt16LE(body + 2),
        sampleRate: buffer.readUInt32LE(body + 4),
        byteRate: buffer.readUInt32LE(body + 8),
        blockAlign: buffer.readUInt16LE(body + 12),
        bitsPerSample: buffer.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      /*
       * 声明 dataSize 小于实际剩余字节时，可能是在尾部夹带音频或伪造小头少计费：
       * 一律按未知处理，不做精确计费。声明大于实际（上传截断）才按实际字节计。
       */
      const actual = buffer.length - body;
      if (size < actual) return 0;
      dataSize = actual;
    }
    offset = body + size + (size % 2);
    if (size <= 0) break;
  }
  if (!fmt || !dataSize) return 0;
  /*
   * 只信任自洽的 PCM/A-law/µ-law/IEEE float 头：
   * byteRate 必须等于 sampleRate × blockAlign，blockAlign 必须等于
   * channels × bitsPerSample / 8。否则客户端可以伪造 byteRate=1
   * 把 25MB 音频算成数千万秒，直接放大费用并锁死预算。
   */
  const { audioFormat, channels, sampleRate, byteRate, blockAlign, bitsPerSample } = fmt;
  const pcmLike = [1, 3, 6, 7, 0xfffe].includes(audioFormat);
  if (!pcmLike) return 0;
  if (!Number.isInteger(channels) || channels < 1 || channels > 8) return 0;
  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000) return 0;
  if (!Number.isInteger(bitsPerSample) || bitsPerSample < 8 || bitsPerSample > 64) return 0;
  const expectedBlockAlign = Math.ceil((channels * bitsPerSample) / 8);
  if (blockAlign !== expectedBlockAlign) return 0;
  if (byteRate !== sampleRate * blockAlign) return 0;
  const seconds = dataSize / byteRate;
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_AUDIO_SECONDS) return 0;
  return seconds;
}

/*
 * MP3 CBR 时长估算：只解析首帧头与帧边界；VBR/Xing、损坏或非 Layer III
 * 一律返回 0，由调用方标记估算/未知，绝不按猜测值计费。
 */
export function estimateMp3Seconds(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return 0;
  let offset = 0;
  if (buffer.length >= 10 && buffer.toString('ascii', 0, 3) === 'ID3') {
    const size =
      ((buffer[6] & 0x7f) << 21) |
      ((buffer[7] & 0x7f) << 14) |
      ((buffer[8] & 0x7f) << 7) |
      (buffer[9] & 0x7f);
    offset = 10 + size;
  }
  // 允许少量 ID3v1/APE 前置字节；最多扫描 64KB 找帧同步。
  const searchEnd = Math.min(buffer.length - 4, offset + 65536);
  for (; offset <= searchEnd; offset += 1) {
    if (buffer[offset] !== 0xff || (buffer[offset + 1] & 0xe0) !== 0xe0) continue;
    const versionBits = (buffer[offset + 1] >> 3) & 0x03;
    const layerBits = (buffer[offset + 1] >> 1) & 0x03;
    if (versionBits === 1 || layerBits !== 1) continue; // 保留版本 / 非 Layer III
    const bitrateIndex = (buffer[offset + 2] >> 4) & 0x0f;
    const sampleIndex = (buffer[offset + 2] >> 2) & 0x03;
    if (bitrateIndex === 0 || bitrateIndex === 15 || sampleIndex === 3) continue;
    const padding = (buffer[offset + 2] >> 1) & 0x01;
    const mpeg1 = versionBits === 3;
    const bitrateTable = mpeg1
      ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0]
      : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
    const sampleTable = mpeg1
      ? [44100, 48000, 32000]
      : versionBits === 2
        ? [22050, 24000, 16000]
        : [11025, 12000, 8000];
    const bitrate = bitrateTable[bitrateIndex] * 1000;
    const sampleRate = sampleTable[sampleIndex];
    const frameLength = Math.floor(((mpeg1 ? 144 : 72) * bitrate) / sampleRate) + padding;
    if (frameLength <= 4 || offset + frameLength + 4 > buffer.length) continue;
    if (
      buffer[offset + frameLength] !== 0xff ||
      (buffer[offset + frameLength + 1] & 0xe0) !== 0xe0
    ) {
      continue;
    }
    // Xing 头表示 VBR；Info 是 CBR 标记，可以继续按 CBR 计算。
    const mono = (buffer[offset + 3] & 0xc0) === 0xc0;
    const sideInfo = mpeg1 ? (mono ? 17 : 32) : (mono ? 9 : 17);
    const tagOffset = offset + 4 + sideInfo;
    if (
      tagOffset + 4 <= buffer.length &&
      buffer.toString('ascii', tagOffset, tagOffset + 4) === 'Xing'
    ) {
      return 0;
    }
    const seconds = ((buffer.length - offset) * 8) / bitrate;
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_AUDIO_SECONDS) return 0;
    return seconds;
  }
  return 0;
}

/** 上游 usage 秒数只接受 finite、正数、可信上限内的值。 */
function trustedAudioSeconds(value) {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 && seconds <= MAX_AUDIO_SECONDS ? seconds : 0;
}

/** 只读取上传文件自己的媒体头估算时长；WAV 精确，MP3 为 CBR 估算。 */
function estimateUploadedAudio(rawBody, boundary) {
  const audioFile = extractMultipartFileBuffer(rawBody, boundary);
  const wavSeconds = estimateWavSeconds(audioFile);
  if (wavSeconds > 0) return { seconds: wavSeconds, exact: true };
  const mp3Seconds = estimateMp3Seconds(audioFile);
  if (mp3Seconds > 0) return { seconds: mp3Seconds, exact: false };
  return { seconds: 0, exact: false };
}

export async function handleAudioTranscriptionRequest({
  res,
  aggregate,
  rawBody,
  contentType,
  clientHeaders,
  signal,
  onUpstream,
  onUsage,
}) {
  // 严格解析 Content-Type，并只把重建后的 canonical 头转发上游：
  // 客户端原始头（xboundary/重复 boundary/引号内嵌值等）不再有任何机会影响上游解析。
  const parsedContentType = parseMultipartContentType(contentType);
  if (!parsedContentType.ok) {
    throw new HttpError(parsedContentType.status, parsedContentType.message);
  }
  const boundary = parsedContentType.boundary;
  const multipart = analyzeAsrMultipart(rawBody, boundary);
  if (multipart.modelParts.length > 1) {
    throw new HttpError(400, 'multipart 中 model 字段重复，无法确定路由模型');
  }
  const modelPart = multipart.modelParts[0] || null;
  if (modelPart?.fileLike) {
    throw new HttpError(400, 'multipart 中 model 字段不能是文件');
  }
  if (modelPart && modelPart.valueEnd - modelPart.valueStart > MULTIPART_FIELD_VALUE_LIMIT) {
    throw new HttpError(400, 'multipart 中 model 字段过长');
  }
  const clientModel = modelPart
    ? rawBody.toString('utf8', modelPart.valueStart, modelPart.valueEnd).trim()
    : '';
  const { response, resource } = await requestNonChatWithFailover(aggregate, {
    model: clientModel,
    modelTypes: NONCHAT_ENTRIES.asr.modelTypes,
    endpointType: NONCHAT_ENTRIES.asr.endpointType,
    entryLabel: NONCHAT_ENTRIES.asr.label,
    rawBody,
    contentType: parsedContentType.contentType,
    /*
     * first/weighted 路由不校验客户端 model；必须把 multipart 里的 model
     * 原位改写为选中资源的上游模型，否则客户端可以指定任意（更贵的）模型，
     * 而计费仍按被选中资源的单价。客户端省略 model 时注入同一个字段，
     * 不能把上游默认模型留给计费资源。文件字节、boundary 与其他字段保持不变。
     */
    prepareRawBody: (resolved) => applyAsrModelField(rawBody, multipart, resolved?.ai?.model),
    timeoutMs: NONCHAT_TIMEOUTS.asr,
    signal,
    clientHeaders,
    onUpstream,
  });
  const { text, payload } = await readJsonUpstream(response);
  const upstreamSeconds = trustedAudioSeconds(
    payload?.usage?.seconds ?? payload?.usage?.duration
  );
  const local = estimateUploadedAudio(rawBody, boundary);
  let audioSeconds = 0;
  let estimated = false;
  if (upstreamSeconds > 0 && (!local.seconds || upstreamSeconds <= local.seconds + 5)) {
    audioSeconds = upstreamSeconds;
  } else if (local.seconds > 0) {
    // 上游缺失/不可信时用本地媒体头；WAV 头自洽即为精确值。
    audioSeconds = local.seconds;
    estimated = !local.exact;
  } else {
    estimated = true;
  }
  reportNonChatUsage({
    onUsage,
    requestType: 'audio_transcription',
    resource,
    model: clientModel || resource?.ai?.model,
    payload,
    units: audioSeconds > 0 ? { audio_seconds: audioSeconds } : null,
    estimated,
    costUnknown: nonChatCostUnknown(resource, 'audio_seconds', audioSeconds),
  });
  sendJsonText(res, response.status, text, upstreamJsonContentType(response));
}

/** 客户端 n 只接受 1–10 的整数；缺失返回 0，非法直接 400，避免上游被放大调用。 */
function normalizeRequestedImageCount(value) {
  if (value === undefined || value === null || value === '') return 0;
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1 || count > MAX_IMAGE_COUNT) {
    throw new HttpError(400, `n 必须是 1–${MAX_IMAGE_COUNT} 之间的整数`);
  }
  return count;
}

/** 资源配置的 maxImages 优先，未配置或越界时用硬上限 10。 */
function resourceMaxImages(resource) {
  const configured = Number(resource?.ai?.typeConfig?.maxImages);
  return Number.isInteger(configured) && configured >= 1 && configured <= MAX_IMAGE_COUNT
    ? configured
    : MAX_IMAGE_COUNT;
}

export async function handleImageGenerationRequest({
  res,
  aggregate,
  body,
  clientHeaders,
  signal,
  onUpstream,
  onUsage,
}) {
  const requestedCount = normalizeRequestedImageCount(body?.n);
  const { response, resource } = await requestNonChatWithFailover(aggregate, {
    model: body?.model,
    modelTypes: NONCHAT_ENTRIES.image.modelTypes,
    endpointType: NONCHAT_ENTRIES.image.endpointType,
    entryLabel: NONCHAT_ENTRIES.image.label,
    body,
    contentType: 'application/json',
    timeoutMs: NONCHAT_TIMEOUTS.image,
    signal,
    clientHeaders,
    onUpstream,
    validateResource: (resolved) => {
      const maxImages = resourceMaxImages(resolved);
      if (requestedCount > maxImages) {
        throw new HttpError(400, `该图像模型单次最多生成 ${maxImages} 张`);
      }
    },
  });
  const { text, payload } = await readJsonUpstream(response);
  const maxImages = resourceMaxImages(resource);
  const responseCount = Array.isArray(payload?.data) ? payload.data.length : null;
  // 上游返回的张数也必须有上界；异常大数组只按可信上限计费并标记估算。
  const images = responseCount != null
    ? Math.min(responseCount, maxImages)
    : requestedCount;
  reportNonChatUsage({
    onUsage,
    requestType: 'images',
    resource,
    model: body?.model,
    payload,
    units: { images },
    estimated: responseCount == null || responseCount > maxImages,
    costUnknown: nonChatCostUnknown(resource, 'images', images),
  });
  sendJsonText(res, response.status, text, upstreamJsonContentType(response));
}

export async function handleModerationRequest({
  res,
  aggregate,
  body,
  clientHeaders,
  signal,
  onUpstream,
  onUsage,
}) {
  const { response, resource } = await requestNonChatWithFailover(aggregate, {
    model: body?.model,
    modelTypes: NONCHAT_ENTRIES.moderation.modelTypes,
    endpointType: NONCHAT_ENTRIES.moderation.endpointType,
    entryLabel: NONCHAT_ENTRIES.moderation.label,
    body,
    contentType: 'application/json',
    timeoutMs: NONCHAT_TIMEOUTS.moderation,
    signal,
    clientHeaders,
    onUpstream,
  });
  const { text, payload } = await readJsonUpstream(response);
  const promptTokens = Math.max(0, Number(payload?.usage?.prompt_tokens) || 0);
  const hasTokens = promptTokens > 0;
  reportNonChatUsage({
    onUsage,
    requestType: 'moderations',
    resource,
    model: body?.model,
    payload,
    units: hasTokens ? { tokens: promptTokens } : null,
    estimated: !hasTokens,
    costUnknown: nonChatCostUnknown(resource, 'tokens', promptTokens),
  });
  sendJsonText(res, response.status, text, upstreamJsonContentType(response));
}

/* ------------------------------------------------------------------ */
/* 视频 HMAC 签名 ID                                                    */
/* ------------------------------------------------------------------ */

function videoSigningKey() {
  return createHmac('sha256', getSecretKey())
    .update(VIDEO_ID_SIGNING_LABEL)
    .digest()
    .subarray(0, VIDEO_ID_SIGNATURE_BYTES);
}

function videoSignature(payloadSegment) {
  return createHmac('sha256', videoSigningKey())
    .update(`${VIDEO_ID_PREFIX}:${payloadSegment}`)
    .digest()
    .subarray(0, VIDEO_ID_SIGNATURE_BYTES)
    .toString('base64url');
}

/** 生成 `sdv1.<payload>.<sig>` 不透明 ID；payload 只含 r/u/t。 */
export function signVideoId(resourceId, upstreamId, issuedAt = Date.now()) {
  const r = Number(resourceId);
  const u = String(upstreamId ?? '').slice(0, VIDEO_ID_MAX_UPSTREAM_LENGTH);
  if (!Number.isInteger(r) || r <= 0 || !u) {
    throw new Error('视频 ID 参数不合法');
  }
  const t = Number(issuedAt);
  const payloadSegment = Buffer.from(
    JSON.stringify({ r, u, t: Number.isFinite(t) && t > 0 ? t : Date.now() })
  ).toString('base64url');
  return `${VIDEO_ID_PREFIX}.${payloadSegment}.${videoSignature(payloadSegment)}`;
}

/** 验签并解析 payload；任何格式/签名/payload 异常都返回 null。 */
export function decodeVideoId(token) {
  const text = String(token || '');
  if (!text.startsWith(`${VIDEO_ID_PREFIX}.`)) return null;
  const parts = text.split('.');
  if (parts.length !== 3) return null;
  const payloadSegment = parts[1];
  const sigSegment = parts[2];
  if (
    !payloadSegment ||
    payloadSegment.length > VIDEO_ID_MAX_PAYLOAD_BYTES ||
    !/^[A-Za-z0-9_-]+$/.test(payloadSegment)
  ) {
    return null;
  }
  if (!/^[A-Za-z0-9_-]{22}$/.test(sigSegment)) return null;
  const expected = videoSignature(payloadSegment);
  const actualBuffer = Buffer.from(sigSegment);
  const expectedBuffer = Buffer.from(expected);
  if (
    actualBuffer.length !== expectedBuffer.length ||
    !timingSafeEqual(actualBuffer, expectedBuffer)
  ) {
    return null;
  }
  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadSegment, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const r = Number(payload.r);
  const u = String(payload.u ?? '');
  const t = Number(payload.t);
  if (!Number.isInteger(r) || r <= 0) return null;
  if (!u || u.length > VIDEO_ID_MAX_UPSTREAM_LENGTH) return null;
  if (!Number.isFinite(t) || t <= 0) return null;
  return { r, u, t };
}

/**
 * 验签后校验归属：资源存在、启用、属于当前聚合、类型为 video 且配置视频端点。
 * 任一失败返回 null；调用方统一 404，不触达上游、不泄露其他聚合信息。
 */
export function verifyVideoId(token, aggregate) {
  const parsed = decodeVideoId(token);
  if (!parsed) return null;
  const resource = findResourceById(parsed.r);
  if (!resource || resource.kind !== 'ai_model' || !resource.enabled) return null;
  const ids = Array.isArray(aggregate?.config?.modelIds)
    ? aggregate.config.modelIds.map((id) => Number(id))
    : [];
  if (!ids.includes(resource.id)) return null;
  if (resourceModelType(resource) !== 'video') return null;
  if (!findAiEndpoint(resource.ai, 'openai-video')) return null;
  return { resource, upstreamId: parsed.u, issuedAt: parsed.t };
}

function videoEndpointPath(endpoint, upstreamId, content = false) {
  const base = String(endpoint?.path || '/v1/videos').replace(/\/+$/, '');
  return `${base}/${encodeURIComponent(String(upstreamId))}${content ? '/content' : ''}`;
}

const VIDEO_URL_KEYS = new Set(['url', 'content_url', 'video_url']);

/**
 * 递归改写视频响应里的 URL 字段（最多 4 层），覆盖 data[]/result 等嵌套结构；
 * 只改写上述固定键名，避免把供应商的其他绝对 URL 误改。
 */
function rewriteVideoUrls(value, contentUrl, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 4) return value;
  if (Array.isArray(value)) {
    return value.map((item) => rewriteVideoUrls(item, contentUrl, depth + 1));
  }
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (VIDEO_URL_KEYS.has(key) && typeof child === 'string') {
      out[key] = contentUrl;
      continue;
    }
    out[key] = rewriteVideoUrls(child, contentUrl, depth + 1);
  }
  return out;
}

function rewriteVideoPayload(payload, slug, signedId) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const contentUrl = `/cc/${slug}/v1/videos/${signedId}/content`;
  const out = rewriteVideoUrls(payload, contentUrl);
  out.id = signedId;
  return out;
}

/** 客户端请求时长只接受 finite、正数、硬上限内；缺失返回 0。 */
function validateRequestedVideoSeconds(body) {
  const candidates = [body?.seconds, body?.duration];
  let requested = 0;
  for (const value of candidates) {
    if (value === undefined || value === null || value === '') continue;
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_VIDEO_SECONDS) {
      throw new HttpError(400, `视频时长必须是 0–${MAX_VIDEO_SECONDS} 秒之间的数字`);
    }
    /*
     * seconds 与 duration 都会原样转发上游；两者不一致时无法确定
     * 上游实际执行哪个值，计费会与执行结果脱钩，直接 400。
     */
    if (requested && seconds !== requested) {
      throw new HttpError(400, 'seconds 与 duration 冲突，请只提交一个视频时长');
    }
    requested = seconds;
  }
  return requested;
}

/** 资源配置 durations 的合法最大值；未配置时用硬上限。 */
function videoMaxSeconds(resource) {
  const durations = resource?.ai?.typeConfig?.durations;
  if (Array.isArray(durations)) {
    const values = durations
      .map((item) => Number(item))
      .filter((item) => Number.isFinite(item) && item > 0 && item <= MAX_VIDEO_SECONDS);
    if (values.length) return Math.max(...values);
  }
  return MAX_VIDEO_SECONDS;
}

/**
 * 视频秒数：上游返回的 finite 值优先（仍受硬上限约束）；上游缺失或不可信时
 * 才回退到已通过上限校验的客户端请求值，并标记 estimated。
 */
function resolveVideoSeconds(payload, body) {
  for (const value of [
    payload?.seconds,
    payload?.duration,
    payload?.duration_seconds,
    payload?.data?.seconds,
  ]) {
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds > 0 && seconds <= MAX_VIDEO_SECONDS) {
      return { seconds, estimated: false };
    }
  }
  for (const value of [body?.seconds, body?.duration]) {
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds > 0 && seconds <= MAX_VIDEO_SECONDS) {
      return { seconds, estimated: true };
    }
  }
  return { seconds: 0, estimated: true };
}

export async function handleVideoCreateRequest({
  res,
  aggregate,
  body,
  clientHeaders,
  signal,
  onUpstream,
  onUsage,
}) {
  const requestedSeconds = validateRequestedVideoSeconds(body);
  const { response, resource } = await requestNonChatWithFailover(aggregate, {
    model: body?.model,
    modelTypes: NONCHAT_ENTRIES.video.modelTypes,
    endpointType: NONCHAT_ENTRIES.video.endpointType,
    entryLabel: NONCHAT_ENTRIES.video.label,
    body,
    contentType: 'application/json',
    timeoutMs: NONCHAT_TIMEOUTS.video,
    signal,
    clientHeaders,
    onUpstream,
    validateResource: (resolved) => {
      const maxSeconds = videoMaxSeconds(resolved);
      if (requestedSeconds > maxSeconds) {
        throw new HttpError(400, `该视频模型单次时长最多 ${maxSeconds} 秒`);
      }
    },
  });
  const { text, payload } = await readJsonUpstream(response);
  let output = text;
  if (payload && payload.id != null) {
    const upstreamId = String(payload.id);
    const signedId = signVideoId(resource.id, upstreamId);
    output = JSON.stringify(rewriteVideoPayload(payload, aggregate.slug, signedId));
  }
  const { seconds, estimated } = resolveVideoSeconds(payload, body);
  reportNonChatUsage({
    onUsage,
    requestType: 'videos_create',
    resource,
    model: body?.model,
    payload,
    units: seconds > 0 ? { video_seconds: seconds } : null,
    estimated,
    costUnknown: nonChatCostUnknown(resource, 'video_seconds', seconds),
  });
  sendJsonText(res, response.status, output, 'application/json; charset=utf-8');
}

export async function handleVideoQueryRequest({
  res,
  aggregate,
  token,
  clientHeaders,
  signal,
  onUpstream,
}) {
  const verified = verifyVideoId(token, aggregate);
  if (!verified) throw new HttpError(404, '视频任务不存在');
  const { resource, upstreamId } = verified;
  const endpoint = findAiEndpoint(resource.ai, 'openai-video');
  const { response } = await requestNonChatWithFailover(aggregate, {
    model: resource.ai.model,
    modelTypes: NONCHAT_ENTRIES.video.modelTypes,
    endpointType: NONCHAT_ENTRIES.video.endpointType,
    entryLabel: NONCHAT_ENTRIES.video.label,
    method: 'GET',
    endpointPath: videoEndpointPath(endpoint, upstreamId, false),
    fixedResource: resource,
    checkBudget: false,
    timeoutMs: VIDEO_QUERY_TIMEOUT_MS,
    signal,
    clientHeaders,
    onUpstream,
  });
  const { text, payload } = await readJsonUpstream(response);
  const signedId = String(token);
  const output = payload ? JSON.stringify(rewriteVideoPayload(payload, aggregate.slug, signedId)) : text;
  sendJsonText(res, response.status, output, 'application/json; charset=utf-8');
}

export async function handleVideoContentRequest({
  res,
  aggregate,
  token,
  clientHeaders,
  signal,
}) {
  const verified = verifyVideoId(token, aggregate);
  if (!verified) throw new HttpError(404, '视频任务不存在');
  const { resource, upstreamId } = verified;
  const endpoint = findAiEndpoint(resource.ai, 'openai-video');
  const { response } = await requestNonChatWithFailover(aggregate, {
    model: resource.ai.model,
    modelTypes: NONCHAT_ENTRIES.video.modelTypes,
    endpointType: NONCHAT_ENTRIES.video.endpointType,
    entryLabel: NONCHAT_ENTRIES.video.label,
    method: 'GET',
    endpointPath: videoEndpointPath(endpoint, upstreamId, true),
    fixedResource: resource,
    checkBudget: false,
    // 视频内容单独放开到 512MB；JSON 入口仍保持 32MB 默认上限。
    maxResponseBytes: MAX_VIDEO_CONTENT_BYTES,
    timeoutMs: VIDEO_QUERY_TIMEOUT_MS,
    signal,
    clientHeaders,
    onUpstream: null,
  });
  await streamUpstreamBinary(response, res, {
    maxBytes: MAX_VIDEO_CONTENT_BYTES,
    fallbackContentType: 'application/octet-stream',
  });
}

/* ------------------------------------------------------------------ */
/* 测试连接                                                            */
/* ------------------------------------------------------------------ */

/** 测试连接的最小请求体：不同端点语义使用各自的协议形状。 */
function testEndpointBody(semantic, model) {
  if (semantic === 'openai-response-compact') return { model, input: 'ping' };
  if (semantic === 'openai-response') {
    return { model, input: 'ping', max_output_tokens: 16 };
  }
  return {
    model,
    max_tokens: 16,
    messages: [{ role: 'user', content: 'ping' }],
  };
}

/** 按端点语义校验测试响应，确认地址与协议类型匹配。 */
function validateTestResponse(semantic, contentType, text) {
  if (
    contentType.includes('text/event-stream') ||
    text.trimStart().startsWith('event:') ||
    text.trimStart().startsWith('data:')
  ) {
    return;
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new AiUpstreamError('上游返回了无法解析的响应', {
      status: 502,
      retryable: false,
    });
  }
  if (isNonStreamErrorPayload(data)) {
    throw new AiUpstreamError('AI 上游返回错误响应', {
      status: 502,
      retryable: false,
    });
  }
  if (semantic === 'anthropic') {
    if (data.type !== 'message' && !Array.isArray(data.content)) {
      throw new AiUpstreamError('上游响应不是 Anthropic Messages 格式', {
        status: 502,
        retryable: false,
      });
    }
    return;
  }
  if (semantic === 'openai') {
    if (!Array.isArray(data.choices)) {
      throw new AiUpstreamError('上游响应缺少 choices，可能不是 OpenAI Chat Completions 接口', {
        status: 502,
        retryable: false,
      });
    }
    return;
  }
  if (semantic === 'openai-response') {
    if (
      data.object !== 'response' &&
      !Array.isArray(data.output) &&
      data.type !== 'response.completed'
    ) {
      throw new AiUpstreamError('上游响应不是 OpenAI Responses 格式', {
        status: 502,
        retryable: false,
      });
    }
  }
  // compact 端点没有稳定的公开响应形状：HTTP 200 且不是错误体即视为通过。
}

/** 内置 0.5 秒静音 WAV，供 ASR 类型化连接测试使用；不落盘、不写日志。 */
export function buildSilentWav(seconds = 0.5, sampleRate = 8000) {
  const safeSeconds = Math.max(0.1, Math.min(600, Number(seconds) || 0.5));
  const samples = Math.max(1, Math.round(safeSeconds * sampleRate));
  const dataSize = samples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

const TEST_MULTIPART_BOUNDARY = '----subdeck-connection-test';

function buildTranscriptionProbe(model) {
  const safeModel = String(model || '').replace(/[\r\n]/g, '');
  const wav = buildSilentWav(0.5);
  return {
    contentType: `multipart/form-data; boundary=${TEST_MULTIPART_BOUNDARY}`,
    body: Buffer.concat([
      Buffer.from(
        `--${TEST_MULTIPART_BOUNDARY}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${safeModel}\r\n` +
          `--${TEST_MULTIPART_BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="probe.wav"\r\nContent-Type: audio/wav\r\n\r\n`
      ),
      wav,
      Buffer.from(`\r\n--${TEST_MULTIPART_BOUNDARY}--\r\n`),
    ]),
  };
}

function typedProbe(semantic, model, typeConfig) {
  switch (semantic) {
    case 'embeddings':
      return { body: JSON.stringify({ model, input: 'ping' }), contentType: 'application/json' };
    case 'jina-rerank':
      return {
        body: JSON.stringify({ model, query: 'ping', documents: ['ping', 'pong'] }),
        contentType: 'application/json',
      };
    case 'image-generation':
      return {
        body: JSON.stringify({ model, prompt: 'ping', n: 1, size: '256x256' }),
        contentType: 'application/json',
      };
    case 'moderation':
      return { body: JSON.stringify({ model, input: 'ping' }), contentType: 'application/json' };
    case 'audio-transcription':
      return buildTranscriptionProbe(model);
    default:
      return null;
  }
}

function validateTypedProbe(semantic, text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new AiUpstreamError('上游返回了无法解析的响应', {
      status: 502,
      retryable: false,
    });
  }
  if (isNonStreamErrorPayload(data)) {
    throw new AiUpstreamError('AI 上游返回错误响应', {
      status: 502,
      retryable: false,
    });
  }
  if (!data || typeof data !== 'object') {
    throw new AiUpstreamError('上游响应格式不符合预期', {
      status: 502,
      retryable: false,
    });
  }
  if (semantic === 'embeddings') {
    if (!Array.isArray(data.data) && !Array.isArray(data.embeddings)) {
      throw new AiUpstreamError('上游响应缺少向量数组，可能不是 Embeddings 接口', {
        status: 502,
        retryable: false,
      });
    }
    return;
  }
  if (semantic === 'jina-rerank') {
    if (!Array.isArray(data.results)) {
      throw new AiUpstreamError('上游响应缺少 results，可能不是 Rerank 接口', {
        status: 502,
        retryable: false,
      });
    }
    return;
  }
  if (semantic === 'moderation') {
    if (!Array.isArray(data.results)) {
      throw new AiUpstreamError('上游响应缺少 results，可能不是 Moderation 接口', {
        status: 502,
        retryable: false,
      });
    }
    return;
  }
  // audio-transcription / image-generation 没有跨供应商的稳定响应形状：
  // HTTP 200 且不是错误体即视为连通。测试结果不展示转写文本或图片内容。
}

const NONCHAT_TEST_TIMEOUTS = {
  embeddings: NONCHAT_TIMEOUTS.embeddings,
  'jina-rerank': NONCHAT_TIMEOUTS.rerank,
  moderation: NONCHAT_TIMEOUTS.moderation,
  'audio-speech': NONCHAT_TIMEOUTS.tts,
  'audio-transcription': NONCHAT_TIMEOUTS.asr,
  'image-generation': NONCHAT_TIMEOUTS.image,
};

/** 管理员 TTS 连接测试内部失败标记 → 固定错误码；公开 /cc 不使用。 */
const TTS_TEST_AUDIO_FAILURE_CODES = {
  empty: 'tts_test_audio_empty',
  invalid: 'tts_test_audio_invalid',
};

export async function testAiUpstream({ resource, ai, apiKey, signal }) {
  const config = ai || resource?.ai;
  if (!config?.baseUrl || !config?.model) {
    throw new HttpError(400, '请先填写接口地址和模型名称');
  }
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

  const modelType = config.modelType
    ? normalizeAiModelType(config.modelType)
    : inferAiModelType(config);
  if (modelType === 'video') {
    throw new HttpError(400, '视频类型暂不支持连接测试；请用 /v1/videos 创建任务验证');
  }

  const endpoints = Array.isArray(config.endpoints) && config.endpoints.length
    ? config.endpoints
    : defaultAiEndpoints(config.protocol);
  const results = [];
  // 仅管理员 TTS 测试：保存首个端点的本次音频，供 test 响应直接试听，不二次合成。
  let testAudio = null;
  for (const endpoint of endpoints) {
    const semantic = aiEndpointSemantic(endpoint);
    const label = aiEndpointInfo(endpoint.type)?.label || endpoint.type;
    const started = Date.now();
    try {
      if (!semantic) {
        throw new HttpError(
          400,
          `端点「${label}」无法判断协议，请检查端点类型或路径`
        );
      }
      const chatSemantic = [
        'openai',
        'anthropic',
        'openai-response',
        'openai-response-compact',
      ].includes(semantic);
      if (modelType !== 'chat' && chatSemantic) {
        throw new HttpError(
          400,
          `端点「${label}」是对话端点，与模型类型「${aiModelTypeInfo(modelType)?.label || modelType}」不匹配`
        );
      }
      if (modelType === 'chat' && !chatSemantic) {
        throw new HttpError(
          400,
          `端点「${label}」不是对话端点，与模型类型「对话」不匹配`
        );
      }

      if (semantic === 'openai-video') {
        throw new HttpError(400, '视频类型暂不支持连接测试；请用 /v1/videos 创建任务验证');
      }

      let response;
      let contentType;
      let text = '';
      let audioBytes = 0;
      if (chatSemantic) {
        response = await fetchAiUpstream({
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
        contentType = String(response.headers.get('content-type') || '').toLowerCase();
        text = await readResponseText(response, undefined, { timeoutMs: TEST_TIMEOUT_MS });
        validateTestResponse(semantic, contentType, text);
      } else {
        const timeoutMs = NONCHAT_TEST_TIMEOUTS[semantic] || TEST_TIMEOUT_MS;
        let responseStatus = 0;
        if (semantic === 'audio-speech') {
          const provider = resolveTtsProvider(config);
          // 固定试听短句；不接受自定义文本，也不额外指定 voice（沿用 defaultVoice/§7 回退）。
          const probeBody = {
            model: config.model,
            input: TTS_TEST_AUDIO_TEXT,
            response_format: 'mp3',
          };
          if (provider === 'openai' || provider === 'azure') {
            // 连接测试只需要打通上游；未配置默认音色时用 OpenAI 通用音色探测。
            const configVoice = typeof config.typeConfig?.defaultVoice === 'string'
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
          response = await fetchAiUpstreamRaw({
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
          responseStatus = response.status;
          contentType = String(response.headers.get('content-type') || '').toLowerCase();
          // 所有 provider 都解码完整音频；MiniMax URL 与 200 非音频在这里失败。
          const collected = await collectTtsProviderResponse({
            provider,
            response,
            resolved,
            signal,
            timeoutMs,
          });
          audioBytes = collected.bytes;
          if (modelType === 'tts' && results.length === 0) {
            // 试听音频只取本次测试已收集的响应；>2MiB 不生成 Base64、不返回半截。
            const audioContentType =
              String(collected.contentType || '').split(';')[0].trim().toLowerCase() ||
              ttsContentTypeForProvider(resolved.provider, resolved.format);
            testAudio = collected.bytes <= TTS_TEST_AUDIO_MAX_BYTES
              ? {
                  audio: collected.audio.toString('base64'),
                  audioContentType,
                  audioBytes: collected.bytes,
                }
              : { audioBytes: collected.bytes, tooLarge: true };
          }
        } else {
          const probe = typedProbe(semantic, config.model, config.typeConfig);
          if (!probe) {
            throw new HttpError(400, `端点「${label}」暂不支持类型化连接测试`);
          }
          response = await fetchAiUpstreamRaw({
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
          responseStatus = response.status;
          contentType = String(response.headers.get('content-type') || '').toLowerCase();
          text = await readResponseText(response, undefined, { timeoutMs });
          validateTypedProbe(semantic, text);
        }
        results.push({
          type: endpoint.type,
          ok: true,
          latencyMs: Date.now() - started,
          status: responseStatus || response.status,
          ...(audioBytes > 0 ? { audioBytes } : {}),
        });
        continue;
      }
      results.push({
        type: endpoint.type,
        ok: true,
        latencyMs: Date.now() - started,
        status: response.status,
        ...(audioBytes > 0 ? { audioBytes } : {}),
      });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      const status = err instanceof AiUpstreamError && err.status === 504 ? 504 : 502;
      const detail = err instanceof AiUpstreamError && err.detail ? err.detail : err.message;
      // 空音频/解码失败只在管理员测试路径转成固定 code；公开 /cc 仍只用通用错误形态。
      const audioFailureCode =
        semantic === 'audio-speech' && err instanceof AiUpstreamError && err.ttsAudioFailure
          ? TTS_TEST_AUDIO_FAILURE_CODES[err.ttsAudioFailure]
          : '';
      // 组合 Key 的两段都要脱敏；连接测试同样不能把上游地址/主机带进管理端文案。
      throw new HttpError(
        status,
        `端点「${label}」测试失败：${sanitizeUpstreamError(
          detail,
          upstreamSecretCandidates(key),
          upstreamRedactValues(config)
        )}`,
        audioFailureCode ? { code: audioFailureCode } : {}
      );
    }
  }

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
