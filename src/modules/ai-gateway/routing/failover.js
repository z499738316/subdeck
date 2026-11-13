import {
  anthropicToOpenAiRequest,
  normalizeAiAuthMode,
  openAiToAnthropicRequest,
} from '../../../shared/ai/protocol/index.js';
import { HttpError } from '../../../errors.js';
import { activeAbortTracker, markCandidateSelected } from '../abort-tracker.js';
import { AiUpstreamError } from '../errors.js';
import {
  fetchAiUpstream,
  resourceKey,
  sanitizeUpstreamError,
  upstreamRedactValues,
} from '../http.js';
import { withDefaultThinkingDisabled } from '../protocol/validate.js';
import { clearCooldown, markCooldown } from '../state.js';
import {
  hasEnabledExtraKeys,
  markUpstreamKeyFailure,
  markUpstreamKeySuccess,
  selectUpstreamKeys,
} from '../upstream-keys.js';
import {
  budgetHttpError,
  checkBudgetScope,
  tokenBudgetAppliesToAggregate,
  tokenBudgetAppliesToModel,
} from '../usage/index.js';
import {
  clientModelLabel,
  enabledAiResources,
  isNormalStrategy,
  missingEndpointMessage,
  normalCandidates,
  normalizeClientModel,
  orderCandidates,
  selectUpstreamEndpoint,
} from './candidates.js';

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
 * 选出本次请求的候选列表。
 * 常规策略（normal）：候选严格限定为客户端 model 在聚合 modelIds 内精确同名的资源；
 * 不可用（停用 / 无 Key）直接 503、池内无同名直接 404，均在发起上游前返回。
 * failover=false 时先按当前入站过滤，再取第一个能服务该入站的同名资源。
 */
function collectCandidates(aggregate, body, inbound) {
  const failover = aggregate?.config?.failover !== false;
  if (isNormalStrategy(aggregate)) {
    const candidates = normalCandidates(
      aggregate,
      enabledAiResources(aggregate),
      body?.model,
      Date.now(),
      { inbound },
    );
    const capable = candidates.filter((resource) => selectUpstreamEndpoint(resource.ai, inbound));
    if (!capable.length) throw new HttpError(400, missingEndpointMessage(inbound));
    return failover ? capable : capable.slice(0, 1);
  }
  const candidates = orderCandidates(aggregate, enabledAiResources(aggregate));
  return failover ? candidates : candidates.slice(0, 1);
}

/**
 * 上游多 key：没有额外 key 时完全走 1.29.1 的单 key 路径
 * （保留 resourceKey 的解密错误文案与原有冷却行为）。
 * 返回 null 表示该模型本次跳过（所有 key 冷却 / key 读取失败），错误写入 state。
 */
function resolveResourceKeys(resource, ai, state) {
  const useMultiKey = normalizeAiAuthMode(ai?.auth) !== 'none' && hasEnabledExtraKeys(resource.id);
  if (useMultiKey) {
    const keyEntries = selectUpstreamKeys(resource);
    if (!keyEntries.length) {
      // 所有 key 都在冷却：跳过该模型，交给既有故障转移。
      state.lastError = new AiUpstreamError(`AI 模型「${resource.name}」的所有上游密钥均在冷却中`, {
        status: 503,
        retryable: true,
      });
      return null;
    }
    return { keyEntries, useMultiKey };
  }
  let apiKey;
  try {
    apiKey = resourceKey(resource);
  } catch (err) {
    state.lastError =
      err instanceof HttpError
        ? new AiUpstreamError(err.message, { status: 502, retryable: true })
        : new AiUpstreamError('无法读取上游 API Key', { status: 502, retryable: true });
    return null;
  }
  return { keyEntries: [{ id: 'default', key: apiKey, isDefault: true }], useMultiKey };
}

/** 按入站协议生成上游请求体，并应用默认 thinking.disabled 兼容注入。 */
function buildUpstreamBody({ body, stream, ai, inbound, wire }) {
  let upstreamBody;
  if (inbound === 'openai') {
    upstreamBody =
      wire === 'openai' ? { ...body, model: ai.model } : openAiToAnthropicRequest(body, ai.model);
  } else if (inbound === 'responses' || inbound === 'responses-compact') {
    upstreamBody = { ...body, model: ai.model };
  } else {
    upstreamBody =
      wire === 'openai' ? anthropicToOpenAiRequest(body, ai.model) : { ...body, model: ai.model };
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
  return { upstreamBody, injectedThinking: upstreamBody !== bodyBeforeThinking };
}

/** 发起一次上游请求；被 thinking.disabled 拒绝时去字段重试一次。 */
async function fetchKeyWithThinkingRetry(fetchUpstream, upstreamBody, injectedThinking) {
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
function notifyUpstream(onUpstream, { resource, ai, wire, endpoint }) {
  if (typeof onUpstream !== 'function') return;
  try {
    onUpstream({ resource, model: ai.model, protocol: wire, endpointType: endpoint.type });
  } catch {
    /* 访问日志失败不能影响网关响应 */
  }
}

/**
 * 归类一次 key 尝试的失败并更新 state。
 * 返回 stopModel=true 表示不再换 key（配置/地址错误），stopAll=true 表示
 * 400/422 等客户端参数问题，换 key 或换模型都不会成功，立即停止全部候选。
 */
function handleKeyFailure(err, { signal, ai, resource, keyEntry, useMultiKey, state }) {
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
    if (useMultiKey) markUpstreamKeyFailure(resource.id, keyEntry, err.upstreamStatus);
    return { stopModel: false, stopAll: false };
  }
  if (useMultiKey) markUpstreamKeyFailure(resource.id, keyEntry, 0);
  return { stopModel: false, stopAll: false };
}

/**
 * 依次尝试该模型的全部 key；成功时返回 { response, apiKey }。
 * 失败返回 { modelFailed, stopAll }，由调用方决定是否切换模型。
 */
async function attemptResourceKeys(context) {
  const { resource, ai, keyEntries, useMultiKey, upstreamBody, injectedThinking } = context;
  const { endpoint, wire, stream, clientHeaders, signal, onUpstream, state } = context;
  let modelFailed = false;
  for (const keyEntry of keyEntries) {
    const apiKey = keyEntry.key;
    state.attemptedUpstream = true;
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
      const response = await fetchKeyWithThinkingRetry(
        fetchUpstream,
        upstreamBody,
        injectedThinking,
      );
      clearCooldown(resource.id);
      if (useMultiKey) markUpstreamKeySuccess(resource.id, keyEntry);
      notifyUpstream(onUpstream, { resource, ai, wire, endpoint });
      return { response, apiKey };
    } catch (err) {
      const outcome = handleKeyFailure(err, {
        signal,
        ai,
        resource,
        keyEntry,
        useMultiKey,
        state,
      });
      modelFailed = true;
      if (outcome.stopAll) return { modelFailed, stopAll: true };
      if (outcome.stopModel) break;
    }
  }
  return { modelFailed, stopAll: false };
}

/**
 * 与 candidates.js 内部 normalModelUnavailableError 同文案的 503；
 * 该 helper 目前未从 candidates.js 导出，这里只做同名同语义的最小副本。
 */
function normalModelUnavailableError(model) {
  return new HttpError(503, `模型「${clientModelLabel(model)}」当前没有可用上游`);
}

/** 模型级冷却：网络错误与 5xx/429 的时长由 markCooldown 统一决定。 */
function markModelFailover(resourceId, lastError, modelFailed) {
  if (!modelFailed) return;
  const status = lastError instanceof AiUpstreamError ? lastError.upstreamStatus : 0;
  markCooldown(resourceId, status);
}

/** 全部候选耗尽后的错误归并；顺序与旧实现完全一致。 */
function throwFailoverExhausted({ body, inbound, normal, list, state }) {
  const { lastError, budgetBlock, sawSupported, attemptedUpstream } = state;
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
    const message =
      list.length > 1 && lastError.retryable !== false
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

/**
 * D8：聚合级预算先于候选排序检查；未配置预算时 checkBudgetScope 立即返回
 * null，不查询计数、不改变 1.29.1 的请求路径。
 */
function checkAggregateBudget(aggregate) {
  const block = checkBudgetScope({
    scopeType: 'aggregate',
    scopeId: aggregate?.id || 0,
    name: aggregate?.name || '',
    budget: aggregate?.config?.budget,
    tokenBudget: tokenBudgetAppliesToAggregate(aggregate),
  });
  if (block) throw budgetHttpError(block);
}

/*
 * 模型级预算：命中硬限额时跳过该模型；若所有候选都被预算拦住，
 * 最后返回 429（而不是 502）。warn 模式不会走到这里。
 */
function modelBudgetBlock(resource) {
  return checkBudgetScope({
    scopeType: 'model',
    scopeId: resource.id,
    name: resource.name,
    budget: resource.ai.budget,
    tokenBudget: tokenBudgetAppliesToModel(resource),
  });
}

/** 尝试单个资源；返回 null 表示跳过，否则返回 key 尝试结果 + 命中信息。 */
async function attemptResource(resource, context) {
  const { body, stream, clientHeaders, signal, inbound, onUpstream, state, candidateIndex } =
    context;
  if (signal?.aborted) throw new HttpError(499, '客户端已断开');
  const selection = selectUpstreamEndpoint(resource.ai, inbound);
  if (!selection) return null;
  state.sawSupported = true;
  const { endpoint, wire } = selection;

  const modelBlock = modelBudgetBlock(resource);
  if (modelBlock) {
    state.budgetBlock = state.budgetBlock || modelBlock;
    return null;
  }

  const keys = resolveResourceKeys(resource, resource.ai, state);
  if (!keys) return null;
  const { upstreamBody, injectedThinking } = buildUpstreamBody({
    body,
    stream,
    ai: resource.ai,
    inbound,
    wire,
  });
  // 候选即将发请求：先补 model/资源归属，让失败/断开的 499 行也能定位上游。
  markCandidateSelected(activeAbortTracker(), {
    candidateIndex,
    model: resource.ai.model,
    resource,
    protocol: wire,
    endpointType: endpoint.type,
    includeEndpointType: inbound !== 'anthropic',
  });
  const outcome = await attemptResourceKeys({
    resource,
    ai: resource.ai,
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
  });
  return { ...outcome, endpoint, wire };
}

/**
 * 按聚合策略依次尝试上游；成功时返回 { response, resource, apiKey, endpoint, wire }。
 * failover=false 时只尝试第一个候选。
 */
export async function requestWithFailover(
  aggregate,
  { body, stream, clientHeaders = {}, signal, inbound = 'anthropic', onUpstream } = {},
) {
  checkAggregateBudget(aggregate);
  const normal = isNormalStrategy(aggregate);
  const list = collectCandidates(aggregate, body, inbound);
  const state = {
    lastError: null,
    budgetBlock: null,
    sawSupported: false,
    attemptedUpstream: false,
  };
  const context = { body, stream, clientHeaders, signal, inbound, onUpstream, state };

  for (const [index, resource] of list.entries()) {
    const outcome = await attemptResource(resource, { ...context, candidateIndex: index + 1 });
    if (outcome?.response) {
      return {
        response: outcome.response,
        resource,
        apiKey: outcome.apiKey,
        endpoint: outcome.endpoint,
        wire: outcome.wire,
      };
    }
    if (outcome?.stopAll) break;
    if (outcome) markModelFailover(resource.id, state.lastError, outcome.modelFailed);
  }

  throwFailoverExhausted({ body, inbound, normal, list, state });
}

export { isInjectedThinkingRejection };
