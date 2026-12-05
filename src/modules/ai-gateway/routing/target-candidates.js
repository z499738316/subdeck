/*
 * AI 聚合路由候选（2.6.0）：直接按 config.targets 解析到模型行。
 *
 * 入站路径决定类型；模式决定名称与排序语义（2026-11-29 用户冻结）：
 * - primary_backup：客户端 model 不参与筛选，候选严格按 targets[] 数组顺序；
 * - regular：客户端 model trim 后与行 mappings 精确匹配，priority 降序分层、
 *   同层按 weight 不放回抽样。
 * 资源/行/key/冷却/端点兼容逐层过滤；该类型没有任何目标 → 404；有目标但全部
 * 不可用/冷却 → 503（冷却严格排除）；端点全不兼容 → 400。常规名称未命中 →
 * 404（OpenAI 风格带 code）；主备不再因名称未命中 404，503/400 用池级文案。
 */
import { aiEndpointSemantic, aiEndpointsOf } from '../../../shared/ai/protocol/index.js';
import { aiEndpointsForModelType } from '../../../shared/ai/models.js';
import { resolveAggregateTargets, resolveTargetRow } from '../../../shared/ai/aggregate-targets.js';
import { HttpError } from '../../../infra/errors.js';
import { getCooldownUntil, nextRandom } from '../state.js';

const LEGACY_STATE = {
  getCooldownUntil: (id) => getCooldownUntil(id),
  nextRandom: () => nextRandom(),
};
import {
  clientModelLabel,
  endpointWire,
  findEndpointByTypes,
  isAiResourceReady,
  missingEndpointMessage,
  normalizeClientModel,
} from '../internal/candidates-common.js';

/** chat 入站 → 类型；非 chat 入口由 handler 显式传 types。 */
export const CHAT_INBOUNDS = ['anthropic', 'openai', 'responses', 'responses-compact'];
const CHAT_TYPE = 'chat';

function scopedEndpointsOf(ai, rowOrModelType) {
  if (rowOrModelType && typeof rowOrModelType === 'object') {
    return Array.isArray(rowOrModelType.effectiveEndpoints)
      ? rowOrModelType.effectiveEndpoints
      : [];
  }
  if (typeof rowOrModelType === 'string' && rowOrModelType) {
    return aiEndpointsForModelType(ai, rowOrModelType);
  }
  return aiEndpointsOf(ai);
}

function findScopedEndpoint(ai, type, rowOrModelType) {
  const endpoints = scopedEndpointsOf(ai, rowOrModelType);
  const exact = endpoints.find((item) => item?.type === type);
  if (exact) return exact;
  return endpoints.find((item) => aiEndpointSemantic(item) === type) || null;
}

/**
 * 根据客户端入站接口选择上游端点（chat 入站）。
 * 传命中模型行时只在该行有效端点内选择；传类型字符串/缺省时保持旧资源级行为。
 * 返回 null 表示没有可服务这个入站接口的端点。
 */
export function selectUpstreamEndpoint(ai, inbound, rowOrModelType = null) {
  if (inbound === 'responses') {
    const endpoint = findScopedEndpoint(ai, 'openai-response', rowOrModelType);
    return endpoint ? { endpoint, wire: endpointWire(endpoint) } : null;
  }
  if (inbound === 'responses-compact') {
    const endpoint = findScopedEndpoint(ai, 'openai-response-compact', rowOrModelType);
    return endpoint ? { endpoint, wire: endpointWire(endpoint) } : null;
  }
  if (inbound === 'openai') {
    const direct = findScopedEndpoint(ai, 'openai', rowOrModelType);
    if (direct) return { endpoint: direct, wire: endpointWire(direct) };
    const converted = findScopedEndpoint(ai, 'anthropic', rowOrModelType);
    return converted ? { endpoint: converted, wire: endpointWire(converted) } : null;
  }
  const direct = findScopedEndpoint(ai, 'anthropic', rowOrModelType);
  if (direct) return { endpoint: direct, wire: endpointWire(direct) };
  const converted = findScopedEndpoint(ai, 'openai', rowOrModelType);
  return converted ? { endpoint: converted, wire: endpointWire(converted) } : null;
}

/** 聚合目标池：逐项目标解析到 {resource,row}；失效目标保留 valid=false 供计数。 */
export function targetPool(aggregate, lookupResource) {
  if (typeof lookupResource !== 'function') throw new Error('targetPool 需要注入资源查找函数');
  const resolved = resolveAggregateTargets(aggregate?.config, lookupResource);
  const entries = resolved.targets.map((target) => {
    const resource = lookupResource(target.resourceId);
    const hit = resolveTargetRow(target, resource);
    return {
      target,
      resource: hit.ok ? resource : resource || null,
      row: hit.ok ? hit.row : null,
      valid: hit.ok,
      invalidReason: hit.ok ? '' : hit.reason,
      mode: resolved.mode,
    };
  });
  return { mode: resolved.mode, targets: resolved.targets, entries };
}

/** 聚合引用的全部 AI 资源（目标顺序、去重；含停用资源）。 */
export function enabledAiResources(aggregate, lookupResource) {
  if (typeof lookupResource !== 'function')
    throw new Error('enabledAiResources 需要注入资源查找函数');
  const out = [];
  const seen = new Set();
  for (const target of resolveAggregateTargets(aggregate?.config, lookupResource).targets) {
    const resource = lookupResource(target.resourceId);
    if (!resource || resource.kind !== 'ai_model' || seen.has(resource.id)) continue;
    seen.add(resource.id);
    out.push(resource);
  }
  return out;
}

/** 按模式排序：primary_backup 保持 targets[] 输入顺序；regular 同层按 weight 抽样。 */
export function orderCandidatesByMode(candidates, mode, state = LEGACY_STATE) {
  if (mode !== 'regular') return [...candidates];
  const layers = new Map();
  candidates.forEach((candidate) => {
    const priority = Number(candidate.target?.priority) || 10;
    if (!layers.has(priority)) layers.set(priority, []);
    layers.get(priority).push(candidate);
  });
  const priorities = [...layers.keys()].sort((a, b) => b - a);
  const ordered = [];
  for (const priority of priorities) {
    ordered.push(...weightedLayer(layers.get(priority), state));
  }
  return ordered;
}

/** 同一优先级层按 weight 比例不放回抽样；weight 来自目标，缺省 10。 */
function weightedLayer(candidates, state) {
  const remaining = candidates.map((candidate) => ({
    candidate,
    weight: Number(candidate.target?.weight) || 10,
  }));
  const ordered = [];
  while (remaining.length) {
    const total = remaining.reduce((sum, item) => sum + item.weight, 0);
    let target = state.nextRandom() * total;
    let picked = remaining.length - 1;
    for (let index = 0; index < remaining.length; index += 1) {
      target -= remaining[index].weight;
      if (target < 0) {
        picked = index;
        break;
      }
    }
    ordered.push(remaining[picked].candidate);
    remaining.splice(picked, 1);
  }
  return ordered;
}

function modelNotFoundError(model, inbound, { openAiStyle = false } = {}) {
  const message = `模型「${clientModelLabel(model)}」不在该聚合的模型池中`;
  const code = openAiStyle || inbound === 'openai' || inbound.startsWith('responses');
  return new HttpError(404, message, code ? { error: { code: 'model_not_found' } } : {});
}

function unavailableError(model, entryLabel) {
  const message = model
    ? `模型「${clientModelLabel(model)}」当前没有可用上游`
    : `该聚合的${entryLabel}模型当前均不可用`;
  return new HttpError(503, message);
}

function noTypeTargetsError(entryLabel) {
  return new HttpError(404, `该聚合未配置${entryLabel}模型`);
}

function endpointMissingError(model, entryLabel, endpointTypes) {
  if (model) {
    return new HttpError(
      400,
      `模型「${clientModelLabel(model)}」未配置${entryLabel}端点（${endpointTypes.join(' / ')}）`,
    );
  }
  return new HttpError(
    400,
    `该聚合的${entryLabel}模型均未配置可用端点（${endpointTypes.join(' / ')}）`,
  );
}

function isAvailable(entry) {
  return (
    Boolean(entry.resource?.enabled) &&
    Boolean(entry.row?.enabled) &&
    isAiResourceReady(entry.resource)
  );
}

function notCooling(entry, now, state) {
  return state.getCooldownUntil(entry.resource.id) <= now;
}

function eligibleOrThrow(entries, model, entryLabel, now, state) {
  const eligible = entries.filter(isAvailable);
  if (!eligible.length) throw unavailableError(model, entryLabel);
  const available = eligible.filter((entry) => notCooling(entry, now, state));
  if (!available.length) throw unavailableError(model, entryLabel);
  return available;
}

/** 对话入站候选：目标类型固定 chat，端点按入站协议兼容。 */
export function buildChatCandidates(
  aggregate,
  {
    clientModel = '',
    inbound = 'anthropic',
    now = Date.now(),
    lookupResource = null,
    state = LEGACY_STATE,
  } = {},
) {
  const pool = targetPool(aggregate, lookupResource);
  const typed = pool.entries.filter((entry) => entry.target.type === CHAT_TYPE);
  if (!typed.length) throw noTypeTargetsError('对话');
  const regular = pool.mode === 'regular';
  const model = normalizeClientModel(clientModel);
  let named = typed.filter((entry) => entry.valid);
  if (regular && model) {
    named = named.filter((entry) => entry.row.mappings.includes(model));
    if (!named.length) throw modelNotFoundError(model, inbound);
  }
  const available = eligibleOrThrow(named, regular ? model : '', '对话', now, state);
  const endpointOk = available.filter((entry) =>
    Boolean(selectUpstreamEndpoint(entry.resource.ai, inbound, entry.row)),
  );
  if (!endpointOk.length) throw new HttpError(400, missingEndpointMessage(inbound));
  return orderCandidatesByMode(endpointOk, pool.mode, state);
}

/** 非对话入口候选：types 由 handler 声明，端点类型由入口声明。 */
export function buildNonChatCandidates(
  aggregate,
  {
    model = '',
    types = [],
    endpointTypes = [],
    entryLabel = '该入口',
    now = Date.now(),
    lookupResource = null,
    state = LEGACY_STATE,
  } = {},
) {
  const pool = targetPool(aggregate, lookupResource);
  const acceptedTypes = Array.isArray(types) && types.length ? types : [];
  const typed = pool.entries.filter((entry) => acceptedTypes.includes(entry.target.type));
  if (!typed.length) throw noTypeTargetsError(entryLabel);
  const regular = pool.mode === 'regular';
  const clientModel = normalizeClientModel(model);
  let named = typed.filter((entry) => entry.valid);
  if (regular && clientModel) {
    named = named.filter((entry) => entry.row.mappings.includes(clientModel));
    if (!named.length) throw modelNotFoundError(clientModel, 'openai', { openAiStyle: true });
  }
  const acceptedEndpoints = (
    Array.isArray(endpointTypes) && endpointTypes.length ? endpointTypes : []
  ).filter(Boolean);
  const available = eligibleOrThrow(named, regular ? clientModel : '', entryLabel, now, state);
  const endpointOk = available.filter((entry) =>
    Boolean(findEndpointByTypes(entry.resource.ai, acceptedEndpoints, entry.row)),
  );
  if (!endpointOk.length) {
    throw endpointMissingError(regular ? clientModel : '', entryLabel, acceptedEndpoints);
  }
  return orderCandidatesByMode(endpointOk, pool.mode, state);
}

/** 兼容导出：旧调用方拿资源列表，新代码应使用 candidate 的 {resource,row}。 */
export function resolveNonChatCandidates(aggregate, options = {}) {
  const endpointTypes =
    Array.isArray(options.endpointTypes) && options.endpointTypes.length
      ? options.endpointTypes
      : [options.endpointType].filter(Boolean);
  return dedupeResources(
    buildNonChatCandidates(aggregate, {
      model: options.model,
      types: options.modelTypes,
      endpointTypes,
      entryLabel: options.entryLabel,
      lookupResource: options.lookupResource,
      state: options.state,
    }),
  );
}

/** 兼容导出：旧调用方拿资源列表；传入的 resources 作为资源查找覆盖。 */
export function orderCandidates(aggregate, resources, now = Date.now(), state = LEGACY_STATE) {
  return dedupeResources(
    buildChatCandidates(aggregate, {
      now,
      lookupResource: lookupFromResources(resources),
      state,
    }),
  );
}

function lookupFromResources(resources) {
  const map = new Map(
    (Array.isArray(resources) ? resources : [])
      .filter((resource) => resource && Number.isInteger(Number(resource.id)))
      .map((resource) => [Number(resource.id), resource]),
  );
  return (id) => map.get(Number(id)) || null;
}

/** 兼容导出：按客户端名称取候选（主备忽略名称，常规精确匹配）；空 model 仍按 400。 */
export function normalCandidates(
  aggregate,
  resources,
  clientModel,
  now = Date.now(),
  { inbound = 'anthropic', state = LEGACY_STATE } = {},
) {
  const model = normalizeClientModel(clientModel);
  if (!model) {
    const extra =
      inbound === 'openai' || inbound.startsWith('responses') ? { param: 'model' } : null;
    throw new HttpError(400, 'model 必须是非空字符串', extra ? { error: extra } : {});
  }
  return dedupeResources(
    buildChatCandidates(aggregate, {
      clientModel: model,
      inbound,
      now,
      lookupResource: lookupFromResources(resources),
      state,
    }),
  );
}

function dedupeResources(candidates) {
  const seen = new Set();
  const out = [];
  for (const candidate of candidates) {
    if (seen.has(candidate.resource.id)) continue;
    seen.add(candidate.resource.id);
    out.push(candidate.resource);
  }
  return out;
}

/** 兼容导出：模式是否为 regular（经共享旧配置派生，不直接读 strategy）。 */
export function isNormalStrategy(aggregate, lookupResource) {
  if (typeof lookupResource !== 'function')
    throw new Error('isNormalStrategy 需要注入资源查找函数');
  return resolveAggregateTargets(aggregate?.config, lookupResource).mode === 'regular';
}
