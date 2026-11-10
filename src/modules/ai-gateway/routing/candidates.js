import { findAiEndpoint } from '../../../shared/ai/protocol/index.js';
import { HttpError } from '../../../errors.js';
import { getCooldownUntil } from '../state.js';
import {
  clientModelLabel,
  endpointWire,
  isAiResourceReady,
  normalizeClientModel,
  orderByModelIds,
  weightedOrder,
} from '../internal/candidates-common.js';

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
    return converted ? { endpoint: converted, wire: endpointWire(converted) } : null;
  }
  const direct = findAiEndpoint(ai, 'anthropic');
  if (direct) return { endpoint: direct, wire: endpointWire(direct) };
  const converted = findAiEndpoint(ai, 'openai');
  return converted ? { endpoint: converted, wire: endpointWire(converted) } : null;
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

  const available = ready.filter((resource) => getCooldownUntil(resource.id) <= now);
  const cooling = ready.filter((resource) => getCooldownUntil(resource.id) > now);
  return [...weightedOrder(available, aggregate), ...weightedOrder(cooling, aggregate)];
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
export function normalCandidates(
  aggregate,
  resources,
  clientModel,
  now = Date.now(),
  { inbound = 'anthropic' } = {},
) {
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
  const available = eligible.filter((resource) => getCooldownUntil(resource.id) <= now);
  const cooling = eligible.filter((resource) => getCooldownUntil(resource.id) > now);
  return [...available, ...cooling];
}

export {
  DEFAULT_MODEL_WEIGHT,
  MAX_MODEL_WEIGHT,
  MIN_MODEL_WEIGHT,
  clientModelLabel,
  enabledAiResources,
  endpointWire,
  isAiResourceReady,
  isNormalStrategy,
  missingEndpointMessage,
  modelWeightOf,
  normalizeClientModel,
  normalizeModelWeight,
  orderByModelIds,
  resourceEndpointTypes,
  weightedOrder,
} from '../internal/candidates-common.js';
export {
  NONCHAT_ENTRIES,
  findEndpointByTypes,
  nonChatTypeLabel,
  resolveNonChatCandidates,
  resourceModelType,
} from '../internal/nonchat-candidates.js';
