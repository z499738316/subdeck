/*
 * AI 聚合路由候选（2.6.0；2026-12-22 方案 B：候选按对外名四元组）。
 *
 * 入站路径决定类型；模式决定名称与排序语义（2026-11-29 用户冻结）：
 * - primary_backup：客户端 model 不参与筛选，候选严格按 targets[] 数组顺序，
 *   每个对外名目标各占一跳；
 * - regular：客户端 model trim 后与 target.mapping 精确匹配（区分大小写），
 *   priority 降序分层、同层按 weight 不放回抽样。
 * 资源/行/mapping 命中/key/冷却/端点兼容逐层过滤；该类型没有任何目标 → 404；
 * 有目标但全部不可用/冷却 → 503（冷却严格排除）；端点全不兼容 → 400。常规
 * 名称未命中 → 404（OpenAI 风格带 code）；主备不再因名称未命中 404，
 * 503/400 用池级文案。
 */
import { aiEndpointSemantic, aiEndpointsOf } from '../../../shared/ai/protocol/index.js';
import { setCandidateRouteOrder } from '../../../shared/ai/attribution.js';
import { aiEndpointsForModelType } from '../../../shared/ai/models.js';
import { resolveAggregateTargets, resolveTargetRow } from '../../../shared/ai/aggregate-targets.js';
import { HttpError } from '../../../infra/errors.js';
import { getCooldownUntil, nextRandom } from '../state.js';
import type { AiEndpointConfig, AiModelResource, AiModelRow } from '../../../types/ai.js';

const LEGACY_STATE = {
  getCooldownUntil: (id: unknown) => getCooldownUntil(id),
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

/** 目标视图：字段来自 resolveAggregateTargets 的归一结果。 */
type AggregateTarget = ReturnType<typeof resolveAggregateTargets>['targets'][number];

/** 资源视图：lookupResource 注入的资源对象里本文件读取的字段。 */
interface CandidateResource {
  id?: unknown;
  name?: unknown;
  slug?: unknown;
  enabled?: unknown;
  kind?: unknown;
  ai?: AiModelResource | null;
}

/** 目标池条目：失效目标保留 valid=false 供计数。 */
interface TargetPoolEntry {
  target: AggregateTarget;
  resource: CandidateResource | null;
  row: AiModelRow | null | undefined;
  valid: boolean;
  invalidReason: string | undefined;
  mode: string;
}

/** 通过 resolveTargetRow 的条目（resource/row 必然存在）。 */
interface ValidEntry extends TargetPoolEntry {
  resource: CandidateResource;
  row: AiModelRow;
}

/** 冷却/随机源注入 seam（网关 runtime.state 与旧默认实例同形）。 */
interface SelectionState {
  getCooldownUntil(id: unknown): number;
  nextRandom(): number;
}

/** 资源查找注入 seam：与聚合目标解析共用同一签名。 */
type LookupResourceFn = Parameters<typeof resolveAggregateTargets>[1];

function scopedEndpointsOf(
  ai: AiModelResource | null | undefined,
  rowOrModelType: AiModelRow | string | null,
) {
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

function findScopedEndpoint(
  ai: AiModelResource | null | undefined,
  type: string,
  rowOrModelType: AiModelRow | string | null,
) {
  const endpoints: Array<AiModelEndpointLike> = scopedEndpointsOf(ai, rowOrModelType);
  const exact = endpoints.find((item) => item?.type === type);
  if (exact) return exact;
  return endpoints.find((item) => aiEndpointSemantic(item) === type) || null;
}

type AiModelEndpointLike = ReturnType<typeof aiEndpointsOf>[number];

/**
 * 根据客户端入站接口选择上游端点（chat 入站）。
 * 传命中模型行时只在该行有效端点内选择；传类型字符串/缺省时保持旧资源级行为。
 * 返回 null 表示没有可服务这个入站接口的端点。
 */
export function selectUpstreamEndpoint(
  ai: AiModelResource | null | undefined,
  inbound: string,
  rowOrModelType: AiModelRow | string | null = null,
): { endpoint: AiEndpointConfig; wire: string } | null {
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
export function targetPool(aggregate: unknown, lookupResource: unknown) {
  if (typeof lookupResource !== 'function') throw new Error('targetPool 需要注入资源查找函数');
  // 边界：注入的资源查找函数；运行期形状由调用方（b5a runtime/b3c 门面）保证。
  const lookup = lookupResource as LookupResourceFn;
  const resolved = resolveAggregateTargets(
    (aggregate as { config?: unknown } | null)?.config,
    lookup,
  );
  const entries: TargetPoolEntry[] = resolved.targets.map((target) => {
    const found = lookup(target.resourceId);
    const hit = resolveTargetRow(target, found);
    return {
      target,
      // 边界：注入资源为 ai_model 行；失效目标回落 null（与 base 的 resource || null 一致）。
      resource: (hit.ok ? found : found || null) as CandidateResource | null,
      row: hit.ok ? hit.row : null,
      valid: hit.ok,
      invalidReason: hit.ok ? '' : hit.reason,
      mode: resolved.mode,
    };
  });
  return { mode: resolved.mode, targets: resolved.targets, entries };
}

/** 聚合引用的全部 AI 资源（目标顺序、去重；含停用资源）。 */
export function enabledAiResources(aggregate: unknown, lookupResource: unknown) {
  if (typeof lookupResource !== 'function')
    throw new Error('enabledAiResources 需要注入资源查找函数');
  const lookup = lookupResource as LookupResourceFn;
  const out: CandidateResource[] = [];
  const seen = new Set<unknown>();
  for (const target of resolveAggregateTargets(
    (aggregate as { config?: unknown } | null)?.config,
    lookup,
  ).targets) {
    const found = lookup(target.resourceId);
    if (!found || found.kind !== 'ai_model' || seen.has(found.id)) continue;
    seen.add(found.id);
    // 边界：注入资源为 ai_model 行（kind 已校验）。
    out.push(found as CandidateResource);
  }
  return out;
}

/**
 * 按模式排序：primary_backup 保持 targets[] 输入顺序；regular 按 priority 降序分层、
 * 同层按 weight 不放回抽样。对传入的全部目标（含将被跳过的目标）统一排序，使候选列表、
 * 跳过项位置与实际路由/尝试顺序一致；weight 抽样在包含跳过项时对可用子集的相对顺序分布不变。
 */
export function orderCandidatesByMode<T extends TargetPoolEntry>(
  candidates: T[],
  mode: string,
  state: SelectionState = LEGACY_STATE,
) {
  if (mode !== 'regular') return [...candidates];
  const layers = new Map<number, T[]>();
  candidates.forEach((candidate) => {
    const priority = Number(candidate.target?.priority) || 10;
    let layer = layers.get(priority);
    if (!layer) {
      layer = [];
      layers.set(priority, layer);
    }
    layer.push(candidate);
  });
  const priorities = [...layers.keys()].sort((a, b) => b - a);
  const ordered: T[] = [];
  for (const priority of priorities) {
    ordered.push(...weightedLayer(layers.get(priority) as T[], state));
  }
  return ordered;
}

/** 同一优先级层按 weight 比例不放回抽样；weight 来自目标，缺省 10。 */
function weightedLayer<T extends TargetPoolEntry>(candidates: T[], state: SelectionState) {
  const remaining = candidates.map((candidate) => ({
    candidate,
    weight: Number(candidate.target?.weight) || 10,
  }));
  const ordered: T[] = [];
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

function modelNotFoundError(
  model: string,
  inbound: string,
  { openAiStyle = false }: { openAiStyle?: boolean } = {},
) {
  const message = `模型「${clientModelLabel(model)}」不在该聚合的模型池中`;
  const code = openAiStyle || inbound === 'openai' || inbound.startsWith('responses');
  return new HttpError(404, message, code ? { error: { code: 'model_not_found' } } : {});
}

function unavailableError(model: string, entryLabel: string) {
  const message = model
    ? `模型「${clientModelLabel(model)}」当前没有可用上游`
    : `该聚合的${entryLabel}模型当前均不可用`;
  return new HttpError(503, message);
}

function noTypeTargetsError(entryLabel: string) {
  return new HttpError(404, `该聚合未配置${entryLabel}模型`);
}

function endpointMissingError(model: string, entryLabel: string, endpointTypes: string[]) {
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

/** resolveTargetRow 通过 ⇒ resource/row 必然存在；谓词只把该不变量写进类型。 */
function isValidCandidate(entry: TargetPoolEntry): entry is ValidEntry {
  return entry.valid && entry.resource !== null && entry.row != null;
}

function isAvailable(entry: ValidEntry) {
  return (
    Boolean(entry.resource?.enabled) &&
    Boolean(entry.row?.enabled) &&
    isAiResourceReady(entry.resource)
  );
}

function notCooling(entry: ValidEntry, now: number, state: SelectionState) {
  return state.getCooldownUntil(entry.resource.id) <= now;
}

type SkippedCallback = (entry: unknown, reason: string) => void;
interface TypedEvaluation {
  entry: TargetPoolEntry;
  reason: string;
}
interface SkipContext {
  regular: boolean;
  model: string;
  now: number;
  state: SelectionState;
}

function typedSkipReason(
  entry: TargetPoolEntry,
  context: SkipContext,
  endpointOk: (entry: ValidEntry) => boolean,
) {
  if (!isValidCandidate(entry)) return 'invalid_config';
  if (!isAvailable(entry)) return 'invalid_config';
  if (context.regular && context.model && entry.target.mapping !== context.model) {
    return 'other';
  }
  if (!notCooling(entry, context.now, context.state)) return 'cooldown';
  if (!endpointOk(entry)) return 'no_endpoint';
  return '';
}

function evaluateTypedEntries(
  ordered: TargetPoolEntry[],
  context: SkipContext,
  endpointOk: (entry: ValidEntry) => boolean,
): TypedEvaluation[] {
  return ordered.map((entry, index) => {
    setCandidateRouteOrder(entry, index + 1);
    return {
      entry,
      reason: typedSkipReason(entry, context, endpointOk),
    };
  });
}

function notifySkippedEntries(evaluated: TypedEvaluation[], onSkipped?: SkippedCallback) {
  if (typeof onSkipped !== 'function') return;
  for (const item of evaluated) {
    if (!item.reason) continue;
    try {
      onSkipped(item.entry, item.reason);
    } catch {
      /* 采集异常不影响路由 */
    }
  }
}

function selectedEntries(evaluated: TypedEvaluation[]): ValidEntry[] {
  return evaluated.filter((item) => !item.reason).map((item) => item.entry as ValidEntry);
}

function throwChatCandidateError(
  typed: TargetPoolEntry[],
  context: SkipContext,
  inbound: string,
): never {
  const named = typed.filter(isValidCandidate);
  const matched =
    context.regular && context.model
      ? named.filter((entry) => entry.target.mapping === context.model)
      : named;
  if (context.regular && context.model && !matched.length) {
    throw modelNotFoundError(context.model, inbound);
  }
  const available = matched.filter(isAvailable);
  if (!available.length) throw unavailableError(context.regular ? context.model : '', '对话');
  if (!available.some((entry) => notCooling(entry, context.now, context.state))) {
    throw unavailableError(context.regular ? context.model : '', '对话');
  }
  throw new HttpError(400, missingEndpointMessage(inbound));
}

function throwNonChatCandidateError(
  typed: TargetPoolEntry[],
  context: SkipContext,
  entryLabel: string,
  acceptedEndpoints: string[],
): never {
  const named = typed.filter(isValidCandidate);
  const matched =
    context.regular && context.model
      ? named.filter((entry) => entry.target.mapping === context.model)
      : named;
  if (context.regular && context.model && !matched.length) {
    throw modelNotFoundError(context.model, 'openai', { openAiStyle: true });
  }
  const available = matched.filter(isAvailable);
  if (!available.length) {
    throw unavailableError(context.regular ? context.model : '', entryLabel);
  }
  if (!available.some((entry) => notCooling(entry, context.now, context.state))) {
    throw unavailableError(context.regular ? context.model : '', entryLabel);
  }
  throw endpointMissingError(context.regular ? context.model : '', entryLabel, acceptedEndpoints);
}

/** 对话入站选项：字段由 handler/runtime 注入。 */
interface ChatCandidatesOptions {
  clientModel?: unknown;
  inbound?: string;
  now?: number;
  lookupResource?: unknown;
  state?: SelectionState;
  onSkipped?: SkippedCallback;
}

/** 对话入站候选：目标类型固定 chat，端点按入站协议兼容。 */
export function buildChatCandidates(
  aggregate: unknown,
  {
    clientModel = '',
    inbound = 'anthropic',
    now = Date.now(),
    lookupResource = null,
    state = LEGACY_STATE,
    onSkipped,
  }: ChatCandidatesOptions = {},
) {
  const pool = targetPool(aggregate, lookupResource);
  const typed = pool.entries.filter((entry) => entry.target.type === CHAT_TYPE);
  if (!typed.length) throw noTypeTargetsError('对话');
  const regular = pool.mode === 'regular';
  const model = normalizeClientModel(clientModel);
  const context: SkipContext = { regular, model, now, state };
  const ordered = orderCandidatesByMode(typed, pool.mode, state);
  const evaluated = evaluateTypedEntries(ordered, context, (entry) =>
    Boolean(selectUpstreamEndpoint(entry.resource.ai, inbound, entry.row)),
  );
  notifySkippedEntries(evaluated, onSkipped);
  const selected = selectedEntries(evaluated);
  if (!selected.length) throwChatCandidateError(typed, context, inbound);
  return selected;
}

/** 非对话候选选项：types 由 handler 声明，端点类型由入口声明。 */
interface NonChatCandidatesOptions {
  model?: unknown;
  types?: ReadonlyArray<unknown>;
  endpointTypes?: ReadonlyArray<unknown>;
  entryLabel?: string;
  now?: number;
  lookupResource?: unknown;
  state?: SelectionState;
  onSkipped?: SkippedCallback;
}

/** 非对话入口候选：types 由 handler 声明，端点类型由入口声明。 */
export function buildNonChatCandidates(
  aggregate: unknown,
  {
    model = '',
    types = [],
    endpointTypes = [],
    entryLabel = '该入口',
    now = Date.now(),
    lookupResource = null,
    state = LEGACY_STATE,
    onSkipped,
  }: NonChatCandidatesOptions = {},
) {
  const pool = targetPool(aggregate, lookupResource);
  const acceptedTypes = Array.isArray(types) && types.length ? types : [];
  const typed = pool.entries.filter((entry) => acceptedTypes.includes(entry.target.type));
  if (!typed.length) throw noTypeTargetsError(entryLabel);
  const regular = pool.mode === 'regular';
  const clientModel = normalizeClientModel(model);
  const context: SkipContext = { regular, model: clientModel, now, state };
  const acceptedEndpoints = (
    Array.isArray(endpointTypes) && endpointTypes.length ? endpointTypes : []
  ).filter(Boolean) as string[];
  const ordered = orderCandidatesByMode(typed, pool.mode, state);
  const evaluated = evaluateTypedEntries(ordered, context, (entry) =>
    Boolean(findEndpointByTypes(entry.resource.ai, acceptedEndpoints, entry.row)),
  );
  notifySkippedEntries(evaluated, onSkipped);
  const selected = selectedEntries(evaluated);
  if (!selected.length) {
    throwNonChatCandidateError(typed, context, entryLabel, acceptedEndpoints);
  }
  return selected;
}

/** 兼容导出的非对话选项：旧调用方按资源列表使用。 */
interface NonChatResolveOptions {
  endpointTypes?: unknown;
  endpointType?: unknown;
  model?: unknown;
  modelTypes?: unknown;
  entryLabel?: string;
  lookupResource?: unknown;
  state?: SelectionState;
}

/** 兼容导出：旧调用方拿资源列表，新代码应使用 candidate 的 {resource,row}。 */
export function resolveNonChatCandidates(aggregate: unknown, options: NonChatResolveOptions = {}) {
  const endpointTypes =
    Array.isArray(options.endpointTypes) && options.endpointTypes.length
      ? options.endpointTypes
      : [options.endpointType].filter(Boolean);
  return dedupeResources(
    buildNonChatCandidates(aggregate, {
      model: options.model,
      types: options.modelTypes as ReadonlyArray<unknown> | undefined,
      endpointTypes,
      entryLabel: options.entryLabel,
      lookupResource: options.lookupResource,
      state: options.state,
    }),
  );
}

/** 兼容导出：旧调用方拿资源列表；传入的 resources 作为资源查找覆盖。 */
export function orderCandidates(
  aggregate: unknown,
  resources: unknown,
  now: number = Date.now(),
  state: SelectionState = LEGACY_STATE,
) {
  return dedupeResources(
    buildChatCandidates(aggregate, {
      now,
      lookupResource: lookupFromResources(resources),
      state,
    }),
  );
}

function lookupFromResources(resources: unknown) {
  const map = new Map<unknown, CandidateResource>(
    (Array.isArray(resources) ? resources : [])
      .filter((resource: unknown) => {
        const view = resource as { id?: unknown } | null | undefined;
        return Boolean(view) && Number.isInteger(Number(view?.id));
      })
      .map((resource: unknown): [number, CandidateResource] => {
        const view = resource as { id?: unknown };
        return [Number(view.id), resource as CandidateResource];
      }),
  );
  return (id: unknown) => map.get(Number(id)) || null;
}

/** 兼容导出：按客户端名称取候选（主备忽略名称，常规精确匹配）；空 model 仍按 400。 */
export function normalCandidates(
  aggregate: unknown,
  resources: unknown,
  clientModel: unknown,
  now: number = Date.now(),
  {
    inbound = 'anthropic',
    state = LEGACY_STATE,
  }: { inbound?: string; state?: SelectionState } = {},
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

function dedupeResources(candidates: Array<{ resource: CandidateResource }>) {
  const seen = new Set<unknown>();
  const out: CandidateResource[] = [];
  for (const candidate of candidates) {
    if (seen.has(candidate.resource.id)) continue;
    seen.add(candidate.resource.id);
    out.push(candidate.resource);
  }
  return out;
}

/** 兼容导出：模式是否为 regular（经共享旧配置派生，不直接读 strategy）。 */
export function isNormalStrategy(aggregate: unknown, lookupResource: unknown) {
  if (typeof lookupResource !== 'function')
    throw new Error('isNormalStrategy 需要注入资源查找函数');
  const lookup = lookupResource as LookupResourceFn;
  return (
    resolveAggregateTargets((aggregate as { config?: unknown } | null)?.config, lookup).mode ===
    'regular'
  );
}
