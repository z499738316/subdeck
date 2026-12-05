import {
  anthropicToOpenAiRequest,
  normalizeAiAuthMode,
  openAiToAnthropicRequest,
} from '../../../shared/ai/protocol/index.js';
import { matchedMappingOf } from '../../../shared/ai/models.js';
import { HttpError } from '../../../infra/errors.js';
import { activeAbortTracker, markCandidateSelected } from '../abort-tracker.js';
import { AiUpstreamError } from '../errors.js';
import { fetchAiUpstream, sanitizeUpstreamError, upstreamRedactValues } from '../http.js';
import { withDefaultThinkingDisabled } from '../protocol/thinking.js';
import { tokenBudgetAppliesToAggregate } from '../usage/budget-core.js';
import {
  buildChatCandidates,
  clientModelLabel,
  missingEndpointMessage,
  normalizeClientModel,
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
 * 上游密钥有序列表（01 §3.4）：auth=none 不发送密钥；auto 按 sort 取第一个启用，
 * 单请求最多 3 个。返回 null 表示该目标本次跳过（没有启用密钥/全部冷却）。
 */
function resolveResourceKeys(resource, ai, state, runtime) {
  if (normalizeAiAuthMode(ai?.auth) === 'none') {
    return { keyEntries: [{ id: 'none', key: '' }], useMultiKey: false };
  }
  const keyEntries = runtime.selectUpstreamKeys(resource);
  if (!keyEntries.length) {
    state.lastError = new AiUpstreamError(
      `AI 模型「${resource.name}」没有可用的上游密钥（未配置、已停用或全部冷却）`,
      { status: 503, retryable: true },
    );
    return null;
  }
  return { keyEntries, useMultiKey: true };
}

/** 按入站协议生成上游请求体，并应用默认 thinking.disabled 兼容注入。 */
function buildUpstreamBody({ body, stream, ai, inbound, wire, upstreamModel, readThinking }) {
  const model = upstreamModel || ai.model;
  let upstreamBody;
  if (inbound === 'openai') {
    upstreamBody = wire === 'openai' ? { ...body, model } : openAiToAnthropicRequest(body, model);
  } else if (inbound === 'responses' || inbound === 'responses-compact') {
    upstreamBody = { ...body, model };
  } else {
    upstreamBody = wire === 'openai' ? anthropicToOpenAiRequest(body, model) : { ...body, model };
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
  upstreamBody = withDefaultThinkingDisabled(upstreamBody, ai, inbound, body, wire, readThinking);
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
function notifyUpstream(onUpstream, { candidate, model, upstreamModel, wire, endpoint }) {
  if (typeof onUpstream !== 'function') return;
  try {
    onUpstream({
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
function handleKeyFailure(err, { signal, ai, resource, keyEntry, useMultiKey, state, runtime }) {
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
async function attemptTargetKeys(context) {
  const { candidate, ai, keyEntries, useMultiKey, upstreamBody, injectedThinking } = context;
  const { endpoint, wire, stream, clientHeaders, signal, onUpstream, state, runtime } = context;
  const { model, upstreamModel } = context;
  const resource = candidate.resource;
  let modelFailed = false;
  for (const keyEntry of keyEntries) {
    const apiKey = keyEntry.key;
    const keyInfo =
      keyEntry && keyEntry.id === 'none'
        ? { id: 0, name: '' }
        : keyEntry
          ? { id: Number(keyEntry.id), name: String(keyEntry.name || '') }
          : null;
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
        keyInfo,
        fetchImpl: runtime.fetchImpl,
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
function markTargetFailover(resourceId, lastError, modelFailed, runtime) {
  if (!modelFailed) return;
  const status = lastError instanceof AiUpstreamError ? lastError.upstreamStatus : 0;
  runtime.state.markCooldown(resourceId, status);
}

/** 全部候选耗尽后的错误归并；主备用池级文案，常规保留点名客户端模型。 */
function throwFailoverExhausted({ body, inbound, list, state, runtime }) {
  const { lastError, budgetBlock, sawSupported, attemptedUpstream } = state;
  if (!sawSupported && list.length) {
    throw new HttpError(400, missingEndpointMessage(inbound));
  }
  if (!attemptedUpstream) {
    if (budgetBlock) throw runtime.budgetHttpError(budgetBlock);
    const mode = list[0]?.mode || 'primary_backup';
    const model = mode === 'regular' ? normalizeClientModel(body?.model) : '';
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
function checkAggregateBudget(aggregate, runtime) {
  const block = runtime.checkBudgetScope({
    scopeType: 'aggregate',
    scopeId: aggregate?.id || 0,
    name: aggregate?.name || '',
    budget: aggregate?.config?.budget,
    tokenBudget: tokenBudgetAppliesToAggregate(aggregate),
  });
  if (block) throw runtime.budgetHttpError(block);
}

function prepareTargetAttempt(candidate, context, selection) {
  const { body, stream, inbound, state, runtime } = context;
  const { resource, row } = candidate;
  const { endpoint, wire } = selection;
  const model = matchedMappingOf(row, body?.model);
  const upstreamModel = row.model;
  const keys = resolveResourceKeys(resource, resource.ai, state, runtime);
  if (!keys) return null;
  const bodyParts = buildUpstreamBody({
    body,
    stream,
    ai: resource.ai,
    inbound,
    wire,
    upstreamModel,
    readThinking: runtime.readThinking,
  });
  return { keys, endpoint, wire, model, upstreamModel, ...bodyParts };
}

/** 尝试单个目标；返回 null 表示跳过，否则返回 key 尝试结果 + 命中信息。 */
async function attemptTarget(candidate, context) {
  const { stream, clientHeaders, signal, inbound, onUpstream, state, candidateIndex, runtime } =
    context;
  if (signal?.aborted) throw new HttpError(499, '客户端已断开');
  const { resource, row } = candidate;
  const selection = selectUpstreamEndpoint(resource.ai, inbound, row);
  if (!selection) return null;
  state.sawSupported = true;
  const prepared = prepareTargetAttempt(candidate, context, selection);
  if (!prepared) return null;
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
    model,
    upstreamModel,
    runtime,
  });
  return { ...outcome, endpoint, wire, model, upstreamModel };
}

/**
 * 按目标顺序尝试上游；成功时返回 { response, resource, row, target, ... }。
 * 所有模式都按 mode 排序，冷却目标在候选阶段严格排除（不会降级尝试）。
 */
export async function requestWithFailover(
  aggregate,
  { body, stream, clientHeaders = {}, signal, inbound = 'anthropic', onUpstream, runtime } = {},
) {
  if (!runtime) throw new Error('requestWithFailover 需要注入 gateway runtime');
  checkAggregateBudget(aggregate, runtime);
  const list = buildChatCandidates(aggregate, {
    clientModel: body?.model,
    inbound,
    now: runtime.now(),
    lookupResource: runtime.lookupResource,
    state: runtime.state,
  });
  const state = {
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
      runtime,
    });
    if (outcome?.response) {
      return {
        response: outcome.response,
        resource: candidate.resource,
        row: candidate.row,
        target: candidate.target,
        mode: candidate.mode,
        apiKey: outcome.apiKey,
        endpoint: outcome.endpoint,
        wire: outcome.wire,
        model: outcome.model,
        upstreamModel: outcome.upstreamModel,
      };
    }
    if (outcome?.stopAll) break;
    if (outcome) {
      markTargetFailover(candidate.resource.id, state.lastError, outcome.modelFailed, runtime);
    }
  }

  throwFailoverExhausted({ body, inbound, list, state, runtime });
}

export { isInjectedThinkingRejection };
