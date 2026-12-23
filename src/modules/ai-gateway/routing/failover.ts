import {
  anthropicToOpenAiRequest,
  normalizeAiAuthMode,
  openAiToAnthropicRequest,
} from '../../../shared/ai/protocol/index.js';
import { HttpError } from '../../../infra/errors.js';
import { activeAbortTracker, markCandidateSelected } from '../abort-tracker.js';
import {
  markAttributionAttemptFailed,
  planAttributionCandidates,
  recordAttributionSkipped,
  skipAttributionCandidate,
} from '../attribution-tracker.js';
import { AiUpstreamError } from '../errors.js';
import { UPSTREAM_TIMEOUT_MS } from '../constants.js';
import {
  fetchAiUpstream,
  runtimeTimeout,
  sanitizeUpstreamError,
  upstreamRedactValues,
} from '../http.js';
import { withDefaultThinkingDisabled } from '../protocol/thinking.js';
import { tokenBudgetAppliesToAggregate } from '../usage/budget-core.js';
import type { AiEndpointConfig, AiModelResource, AiModelRow } from '../../../types/ai.js';
import {
  buildChatCandidates,
  clientModelLabel,
  missingEndpointMessage,
  normalizeClientModel,
  selectUpstreamEndpoint,
} from './candidates.js';

/** 目标视图：字段来自候选选择结果。 */
type Tgt = ReturnType<typeof buildChatCandidates>[number]['target'];
type C = AiModelResource;
type E = AiEndpointConfig;
type B = Record<string, unknown>;
/** 候选资源视图：lookupResource 注入的资源对象里本文件读取的字段。 */
type CandRes = { id?: unknown; name?: unknown; enabled?: unknown; kind?: unknown; ai?: C | null };
type Cand = { resource: CandRes; row: AiModelRow; target: Tgt; mode: string };
/** 上游密钥条目：明文 key 只在请求作用域内转发。 */
type Key = {
  id?: unknown;
  name?: unknown;
  key?: string;
  mask?: unknown;
  key_prefix?: unknown;
};
/** 冷却/抽样状态 seam（网关 runtime.state 与旧默认实例同形）。 */
type St = { getCooldownUntil(id: unknown): number; nextRandom(): number };
type St2 = St & { clearCooldown(id: unknown): unknown };
type St3 = St2 & { markCooldown(id: unknown, status: number): unknown };
/** 网关 runtime 注入 seam：只声明 routing 层实际调用的成员。 */
type Rt = { selectUpstreamKeys(resource: unknown): Key[]; state: St3; now(): number };
type Rt2 = Rt & { fetchImpl?: unknown; readThinking?: unknown; lookupResource: unknown };
type Rt3 = Rt2 & { budgetHttpError(block: unknown): unknown };
type Rt4 = Rt3 & { checkBudgetScope(args: Record<string, unknown>): unknown };
type Rt5 = Rt4 & { markUpstreamKeyFailure(id: unknown, k: Key, s: unknown): unknown };
type Runtime = Rt5 & { markUpstreamKeySuccess(id: unknown, k: Key): unknown };
/** 请求上下文里的聚合视图：只读取 identity/名称/budget。 */
type Agg = { id?: unknown; name?: unknown; config?: { budget?: unknown } | null };
/** 请求体读取视图：客户端 JSON 只读取 model。 */
type BView = { model?: unknown };
/** buildUpstreamBody 入参：字段由 requestWithFailover 归一。 */
type BodyArgs = { body: unknown; stream: unknown; ai: C; inbound: string };
type BodyArgs2 = BodyArgs & { wire: string; upstreamModel: unknown };
type BodyArgs3 = BodyArgs2 & { readThinking: (() => unknown) | null };
/** withDefaultThinkingDisabled 的请求体形参类型（协议层本地视图）。 */
type ThinkingBody = Parameters<typeof withDefaultThinkingDisabled>[0];
type ThinkingClient = Parameters<typeof withDefaultThinkingDisabled>[3];
/** key 失败归类结果：stopModel 表示不再换 key，stopAll 表示停止全部候选。 */
type FailKind = { stopModel: boolean; stopAll: boolean };
/** 失败归并状态：lastError 的类型由 instanceof 逐步收窄。 */
type Fs = { lastError: unknown; budgetBlock: unknown };
type Fs2 = Fs & { sawSupported: boolean; attemptedUpstream: boolean };
/** 单目标 prepared 结果（keys 为 null 表示跳过该目标）。 */
type Keys = { keys: { keyEntries: Key[]; useMultiKey: boolean } };
type Prep = Keys & { endpoint: E; wire: string; model: unknown };
type Prep2 = Prep & { upstreamModel: unknown; upstreamBody: B; injectedThinking: boolean };
/** 注入回调与目标/失败上下文的组合视图。 */
type PrepCtx = { body: unknown; stream: unknown; inbound: string };
type PrepCtx2 = PrepCtx & { state: Fs2; runtime: Runtime };
type AttemptCtx = { body: unknown; stream: unknown };
type AttemptCtx2 = AttemptCtx & { clientHeaders: Record<string, string | string[] | undefined> };
type AttemptCtx3 = AttemptCtx2 & {
  signal?: AbortSignal | null;
  inbound: string;
  onUpstream?: unknown;
};
type AttemptCtx4 = AttemptCtx3 & { state: Fs2; candidateIndex: number; runtime: Runtime };
type FailCtx = { signal?: AbortSignal | null; ai: C; resource: CandRes; keyEntry: Key };
type FailCtx2 = FailCtx & { useMultiKey: boolean; state: Fs2; runtime: Runtime };
type NotifyCtx = { candidate: Cand; model: unknown; upstreamModel: unknown };
type NotifyCtx2 = NotifyCtx & { wire: string; endpoint: E };
type ExhaustCtx = { body: unknown; inbound: string; list: Cand[] };
type ExhaustCtx2 = ExhaustCtx & { state: Fs2; runtime: Runtime };
/** requestWithFailover 的公共入参（handlers seam 只依赖宽松形状）。 */
type Opts = { body?: unknown; stream?: unknown };
type Opts2 = Opts & { clientHeaders?: Record<string, string | string[] | undefined> };
type Opts3 = Opts2 & { signal?: AbortSignal | null; inbound?: string };
type Opts4 = Opts3 & { onUpstream?: unknown; runtime?: unknown };
/** 成功结果：字段与 handlers 的 FailoverOutcome seam 结构兼容。 */
type Result = { response: Response; resource: { ai: C }; row: AiModelRow };
type Result2 = Result & { target: Tgt; mode: string };
type Result3 = Result2 & { apiKey: string | undefined; endpoint: E };
type Result4 = Result3 & { wire: string; model: string; upstreamModel: unknown };
/** 尝试结果：成功带 response/apiKey；失败以 modelFailed/stopAll 表示。 */
type Attempt = { endpoint: E; wire: string; model: unknown; upstreamModel: unknown };
type Attempt2 = Attempt & { response?: Response; apiKey?: string };
type Attempt3 = Attempt2 & { modelFailed?: boolean; stopAll?: boolean };
/** 单次 key 尝试的上下文。 */
type KeysCtx = { candidate: Cand; ai: C; keyEntries: Key[]; useMultiKey: boolean };
type KeysCtx2 = KeysCtx & Attempt & { upstreamBody: B; injectedThinking: boolean };
type KeysCtx3 = KeysCtx2 & { stream: unknown };
type KeysCtx4 = KeysCtx3 & { clientHeaders: Record<string, string | string[] | undefined> };
type KeysCtx5 = KeysCtx4 & { signal?: AbortSignal | null; onUpstream?: unknown };
type KeysCtx6 = KeysCtx5 & { state: Fs2; runtime: Runtime };

/**
 * 判断上游 400 是否由网关补的 thinking.disabled 引起。
 * Claude 5.x（Fable 5.1 / Opus 5.5 / Sonnet 5.5 等）会拒绝 disabled，
 * 此时去掉网关补的字段重试一次，避免默认兼容策略把正常请求变成 400。
 */
function isInjectedThinkingRejection(err: unknown) {
  return (
    err instanceof AiUpstreamError &&
    err.upstreamStatus === 400 &&
    /thinking/i.test(String(err.detail || ''))
  );
}

/**
 * 上游密钥有序列表（01 §3.4）：auth=none 不发送密钥；auto 按 sort 取第一个启用，
 * 单请求最多 3 个。返回 null 表示该目标本次跳过（没有启用密钥/全部冷却）。
 */
function resolveResourceKeys(
  resource: CandRes,
  ai: AiModelResource | null | undefined,
  state: Fs2,
  runtime: Runtime,
) {
  if (normalizeAiAuthMode(ai?.auth) === 'none') {
    return { keyEntries: [{ id: 'none', key: '' }], useMultiKey: false };
  }
  const keyEntries = runtime.selectUpstreamKeys(resource);
  if (!keyEntries.length) {
    // 同一资源的后续 mapping 目标没有新信息：保留首个真实失败，
    // 避免「无可用密钥」的池级 503 掩盖前一个候选已记录的上游错误。
    if (!state.lastError) {
      state.lastError = new AiUpstreamError(
        `AI 模型「${resource.name}」没有可用的上游密钥（未配置、已停用或全部冷却）`,
        { status: 503, retryable: true },
      );
    }
    return null;
  }
  return { keyEntries, useMultiKey: true };
}

/** 按入站协议生成上游请求体，并应用默认 thinking.disabled 兼容注入。 */
function buildUpstreamBody({
  body,
  stream,
  ai,
  inbound,
  wire,
  upstreamModel,
  readThinking,
}: BodyArgs3) {
  const model = upstreamModel || ai.model;
  // 边界：客户端 JSON 请求体；协议转换函数自行完成字段读取/校验。
  const source = body as Record<string, unknown>;
  let upstreamBody: B;
  if (inbound === 'openai') {
    upstreamBody =
      wire === 'openai'
        ? { ...source, model }
        : {
            ...openAiToAnthropicRequest(
              source as Parameters<typeof openAiToAnthropicRequest>[0],
              model,
            ),
          };
  } else if (inbound === 'responses' || inbound === 'responses-compact') {
    upstreamBody = { ...source, model };
  } else {
    upstreamBody =
      wire === 'openai'
        ? {
            ...anthropicToOpenAiRequest(
              source as Parameters<typeof anthropicToOpenAiRequest>[0],
              model,
            ),
          }
        : { ...source, model };
    // Anthropic 入站 → OpenAI 上游的流式转换路径主动补 include_usage（1.13.0
    // 协议审查 minor-1）：Anthropic 客户端协议要求 message_delta 带 usage，
    // 而 OpenAI 上游默认流式不回 usage 帧，不请求就永远采不到 token 指标。
    // OpenAI→OpenAI 透传路径不注入：纯中继，include_usage 只由客户端驱动。
    if (stream && wire === 'openai') {
      const current = upstreamBody.stream_options as Record<string, unknown> | null | undefined;
      upstreamBody.stream_options = {
        ...(current || {}),
        include_usage: true,
      };
    }
  }
  const bodyBeforeThinking = upstreamBody;
  upstreamBody = withDefaultThinkingDisabled(
    upstreamBody as ThinkingBody,
    ai,
    inbound,
    source as ThinkingClient,
    wire,
    readThinking,
  ) as Record<string, unknown>;
  return { upstreamBody, injectedThinking: upstreamBody !== bodyBeforeThinking };
}

/** 发起一次上游请求；被 thinking.disabled 拒绝时去字段重试一次。 */
async function fetchKeyWithThinkingRetry(
  fetchUpstream: (requestBody: B) => Promise<Response>,
  upstreamBody: B,
  injectedThinking: boolean,
) {
  try {
    return await fetchUpstream(upstreamBody);
  } catch (err) {
    if (!injectedThinking || !isInjectedThinkingRejection(err)) throw err;
    const retryBody = { ...upstreamBody };
    delete retryBody.thinking;
    return fetchUpstream(retryBody);
  }
}

/** 访问日志回调失败不能影响网关响应。 */
function notifyUpstream(
  onUpstream: unknown,
  { candidate, model, upstreamModel, wire, endpoint }: NotifyCtx2,
) {
  if (typeof onUpstream !== 'function') return;
  try {
    const notify = onUpstream as (payload: Record<string, unknown>) => unknown;
    notify({
      resource: candidate.resource,
      row: candidate.row,
      model,
      upstreamModel,
      protocol: wire,
      endpointType: endpoint.type,
      targetType: candidate.target.type,
      mode: candidate.mode,
      priority: candidate.target.priority,
      weight: candidate.target.weight,
    });
  } catch {
    /* 访问日志失败不能影响网关响应 */
  }
}

/**
 * 归类一次 key 尝试的失败并更新 state。
 * 返回 stopModel=true 表示不再换 key（配置/地址错误），stopAll=true 表示
 * 400/422 等客户端参数问题，换 key 或换目标都不会成功，立即停止全部候选。
 */
function handleKeyFailure(
  err: unknown,
  { signal, ai, resource, keyEntry, useMultiKey, state, runtime }: FailCtx2,
): FailKind {
  if (signal?.aborted) throw err;
  if (err instanceof HttpError) {
    // SSRF / DNS 阻止消息会带上配置的主机名；先脱敏再回显给网关客户端。
    state.lastError = new AiUpstreamError(
      sanitizeUpstreamError(err.message, [], upstreamRedactValues(ai)),
      { status: 502, retryable: true },
    );
    return { stopModel: true, stopAll: false };
  }
  state.lastError = err;
  if (err instanceof AiUpstreamError) {
    if (err.retryable === false) return { stopModel: false, stopAll: true };
    if (useMultiKey) runtime.markUpstreamKeyFailure(resource.id, keyEntry, err.upstreamStatus);
    return { stopModel: false, stopAll: false };
  }
  if (useMultiKey) runtime.markUpstreamKeyFailure(resource.id, keyEntry, 0);
  return { stopModel: false, stopAll: false };
}

/**
 * 依次尝试该目标的全部 key；成功时返回 { response, apiKey }。
 * 失败返回 { modelFailed, stopAll }，由调用方决定是否切换目标。
 */
function keyInfoOf(keyEntry: Key | null, keyIndex: number) {
  if (!keyEntry) return null;
  if (keyEntry.id === 'none') return { id: 0, name: '', ordinal: 0, prefix: '' };
  return {
    id: Number(keyEntry.id),
    name: String(keyEntry.name || ''),
    ordinal: keyIndex + 1,
    prefix: String(keyEntry.mask || keyEntry.key_prefix || ''),
  };
}

async function attemptTargetKeys(context: KeysCtx6) {
  const { candidate, ai, keyEntries, useMultiKey, upstreamBody, injectedThinking } = context;
  const { endpoint, wire, stream, clientHeaders, signal, onUpstream, state, runtime } = context;
  const { model, upstreamModel } = context;
  const resource = candidate.resource;
  let modelFailed = false;
  for (const [keyIndex, keyEntry] of keyEntries.entries()) {
    const apiKey = keyEntry.key;
    const keyInfo = keyInfoOf(keyEntry, keyIndex);
    state.attemptedUpstream = true;
    const fetchUpstream = (requestBody: B) =>
      fetchAiUpstream({
        ai,
        apiKey,
        body: requestBody,
        stream,
        clientHeaders,
        signal,
        timeoutMs: runtimeTimeout(runtime, 'chat', UPSTREAM_TIMEOUT_MS),
        endpointPath: endpoint.path as string,
        method: endpoint.method,
        wire,
        keyInfo,
        fetchImpl: runtime.fetchImpl as Parameters<typeof fetchAiUpstream>[0]['fetchImpl'],
      });
    try {
      const response = await fetchKeyWithThinkingRetry(
        fetchUpstream,
        upstreamBody,
        injectedThinking,
      );
      runtime.state.clearCooldown(resource.id);
      if (useMultiKey) runtime.markUpstreamKeySuccess(resource.id, keyEntry);
      notifyUpstream(onUpstream, { candidate, model, upstreamModel, wire, endpoint });
      return { response, apiKey };
    } catch (err) {
      markAttributionAttemptFailed(err, { aborted: Boolean(signal?.aborted) });
      const outcome = handleKeyFailure(err, {
        signal,
        ai,
        resource,
        keyEntry,
        useMultiKey,
        state,
        runtime,
      });
      modelFailed = true;
      if (outcome.stopAll) return { modelFailed, stopAll: true };
      if (outcome.stopModel) break;
    }
  }
  return { modelFailed, stopAll: false };
}

/** 目标级冷却：网络错误与 5xx/429 的时长由 markCooldown 统一决定。 */
function markTargetFailover(
  resourceId: unknown,
  lastError: unknown,
  modelFailed: boolean,
  runtime: Runtime,
) {
  if (!modelFailed) return;
  const status = lastError instanceof AiUpstreamError ? lastError.upstreamStatus : 0;
  runtime.state.markCooldown(resourceId, status);
}

/** 全部候选耗尽后的错误归并；主备用池级文案，常规保留点名客户端模型。 */
function throwFailoverExhausted({ body, inbound, list, state, runtime }: ExhaustCtx2): never {
  const { lastError, budgetBlock, sawSupported, attemptedUpstream } = state;
  const bodyView = body as BView | null | undefined;
  if (!sawSupported && list.length) {
    throw new HttpError(400, missingEndpointMessage(inbound));
  }
  if (!attemptedUpstream) {
    if (budgetBlock) throw runtime.budgetHttpError(budgetBlock);
    const mode = list[0]?.mode || 'primary_backup';
    const model = mode === 'regular' ? normalizeClientModel(bodyView?.model) : '';
    const message = model
      ? `模型「${clientModelLabel(model)}」当前没有可用上游`
      : '该聚合的对话模型当前均不可用';
    throw new AiUpstreamError(message, { status: 503, retryable: true });
  }
  if (budgetBlock && !(lastError instanceof AiUpstreamError)) {
    throw runtime.budgetHttpError(budgetBlock);
  }
  if (lastError instanceof AiUpstreamError) {
    const message =
      list.length > 1 && lastError.retryable !== false
        ? `所有 AI 模型上游均失败：${lastError.message}`
        : lastError.message;
    throw new AiUpstreamError(message, {
      status: lastError.status,
      upstreamStatus: lastError.upstreamStatus,
      retryable: lastError.retryable,
      detail: lastError.detail,
      headers: lastError.extra?.headers || null,
      errorExtra: lastError.extra?.error || null,
      retryAfter: lastError.retryAfter || '',
    });
  }
  if (budgetBlock) throw runtime.budgetHttpError(budgetBlock);
  void body;
  throw new AiUpstreamError('所有 AI 模型上游均不可用', { status: 502, retryable: true });
}

/**
 * D8：聚合级预算先于候选排序检查；未配置预算时 checkBudgetScope 立即返回
 * null，不查询计数、不改变 1.29.1 的请求路径。
 */
function checkAggregateBudget(aggregate: unknown, runtime: Runtime) {
  const view = aggregate as Agg | null | undefined;
  const block = runtime.checkBudgetScope({
    scopeType: 'aggregate',
    scopeId: view?.id || 0,
    name: view?.name || '',
    budget: view?.config?.budget,
    tokenBudget: tokenBudgetAppliesToAggregate(aggregate),
  });
  if (block) throw runtime.budgetHttpError(block);
}

/** 单目标准备：模型行/密钥/上游请求体。 */
function prepareTargetAttempt(
  candidate: Cand,
  context: PrepCtx2,
  selection: { endpoint: AiEndpointConfig; wire: string },
): Prep2 | null {
  const { body, stream, inbound, state, runtime } = context;
  const { resource, row } = candidate;
  const { endpoint, wire } = selection;
  // 访问日志与归因的「实际模型」= 命中目标的对外名（方案 B：目标即对外名）。
  const model = candidate.target.mapping;
  const upstreamModel = row.model;
  const keys = resolveResourceKeys(resource, resource.ai, state, runtime);
  if (!keys) return null;
  const bodyParts = buildUpstreamBody({
    body,
    stream,
    // 边界：有效候选已通过 isAiResourceReady + 端点选择，ai 视图必然存在。
    ai: resource.ai as AiModelResource,
    inbound,
    wire,
    upstreamModel,
    readThinking: runtime.readThinking as (() => unknown) | null,
  });
  return { keys, endpoint, wire, model, upstreamModel, ...bodyParts };
}

/** 尝试单个目标；返回 null 表示跳过，否则返回 key 尝试结果 + 命中信息。 */
async function attemptTarget(candidate: Cand, context: AttemptCtx4): Promise<Attempt3 | null> {
  const { stream, clientHeaders, signal, inbound, onUpstream, state, candidateIndex, runtime } =
    context;
  if (signal?.aborted) {
    skipAttributionCandidate(candidateIndex, 'client_abort');
    throw new HttpError(499, '客户端已断开');
  }
  const { resource, row } = candidate;
  const selection = selectUpstreamEndpoint(resource.ai, inbound, row);
  if (!selection) {
    skipAttributionCandidate(candidateIndex, 'no_endpoint');
    return null;
  }
  state.sawSupported = true;
  const prepared = prepareTargetAttempt(candidate, context, selection);
  if (!prepared) {
    skipAttributionCandidate(candidateIndex, 'no_key');
    return null;
  }
  const { endpoint, wire, model, upstreamModel, keys, upstreamBody, injectedThinking } = prepared;
  // 候选即将发请求：先补 model/资源/目标归属，让失败/断开的 499 行也能定位上游。
  markCandidateSelected(activeAbortTracker(), {
    candidateIndex,
    model,
    upstreamModel,
    resource,
    protocol: wire,
    endpointType: endpoint.type,
    includeEndpointType: inbound !== 'anthropic',
    targetType: candidate.target.type,
    mode: candidate.mode,
    priority: candidate.target.priority,
    weight: candidate.target.weight,
  });
  const outcome = await attemptTargetKeys({
    candidate,
    // 边界：同上，候选可达即 ai 视图存在。
    ai: resource.ai as AiModelResource,
    keyEntries: keys.keyEntries,
    useMultiKey: keys.useMultiKey,
    upstreamBody,
    injectedThinking,
    endpoint,
    wire,
    stream,
    clientHeaders,
    signal,
    onUpstream,
    state,
    model,
    upstreamModel,
    runtime,
  });
  return { ...outcome, endpoint, wire, model, upstreamModel };
}

function chatCandidateOptions(
  aggregate: unknown,
  bodyView: BView | null | undefined,
  inbound: string,
  gw: Runtime,
) {
  const clientModel = bodyView?.model;
  return {
    clientModel,
    inbound,
    now: gw.now(),
    lookupResource: gw.lookupResource,
    state: gw.state,
    onSkipped: (entry: unknown, reason: string) =>
      recordAttributionSkipped(entry, reason, { clientModel }),
  };
}

/**
 * 按目标顺序尝试上游；成功时返回 { response, resource, row, target, ... }。
 * 所有模式都按 mode 排序，冷却目标在候选阶段严格排除（不会降级尝试）。
 */
export async function requestWithFailover(
  aggregate: unknown,
  {
    body,
    stream,
    clientHeaders = {},
    signal,
    inbound = 'anthropic',
    onUpstream,
    runtime,
  }: Opts4 = {},
): Promise<Result4> {
  if (!runtime) throw new Error('requestWithFailover 需要注入 gateway runtime');
  // 边界：注入的网关 runtime；组合根保证形状（b5a runtime / 旧门面同形）。
  const gw = runtime as Runtime;
  const bodyView = body as BView | null | undefined;
  checkAggregateBudget(aggregate, gw);
  const list = buildChatCandidates(
    aggregate,
    chatCandidateOptions(aggregate, bodyView, inbound, gw),
  );
  planAttributionCandidates(list, { clientModel: bodyView?.model });
  const state: Fs2 = {
    lastError: null,
    budgetBlock: null,
    sawSupported: false,
    attemptedUpstream: false,
  };
  const context = { body, stream, clientHeaders, signal, inbound, onUpstream, state };

  for (const [index, candidate] of list.entries()) {
    const outcome = await attemptTarget(candidate, {
      ...context,
      candidateIndex: index + 1,
      runtime: gw,
    });
    if (outcome?.response) {
      return {
        response: outcome.response,
        resource: candidate.resource as { ai: AiModelResource },
        row: candidate.row,
        target: candidate.target,
        mode: candidate.mode,
        apiKey: outcome.apiKey,
        endpoint: outcome.endpoint,
        wire: outcome.wire,
        model: outcome.model as string,
        upstreamModel: outcome.upstreamModel,
      };
    }
    if (outcome?.stopAll) break;
    if (outcome) {
      markTargetFailover(candidate.resource.id, state.lastError, Boolean(outcome.modelFailed), gw);
    }
  }

  throwFailoverExhausted({ body, inbound, list, state, runtime: gw });
}

export { isInjectedThinkingRejection };
