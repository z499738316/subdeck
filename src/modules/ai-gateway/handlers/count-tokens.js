import {
  buildCountTokensEndpointPath,
  estimateAnthropicTokens,
} from '../../../shared/ai/protocol/index.js';
import { activeAbortTracker, markCandidateSelected } from '../abort-tracker.js';
import { COUNT_TOKENS_TIMEOUT_MS } from '../constants.js';
import { AiUpstreamError, sendAnthropicError } from '../errors.js';
import { fetchAiUpstream, readResponseText } from '../http.js';
import { captureUpstreamRequestId, createUsageMetrics, reportUsage } from '../protocol/metrics.js';
import { validateAnthropicMessagesBody } from '../protocol/validate.js';
import { withDefaultThinkingDisabled } from '../protocol/thinking.js';
import { buildChatCandidates, findEndpointByTypes } from '../routing/candidates.js';
import { isInjectedThinkingRejection } from '../routing/failover.js';

import { matchedMappingOf } from '../../../shared/ai/models.js';
import { normalizeAiAuthMode } from '../../../shared/ai/protocol/index.js';

function buildCountTokensBody(body, ai, upstreamModel, readThinking) {
  // count_tokens 只统计输入内容；去掉生成参数，避免上游按 Messages 接口校验
  // （2026-10-21 起 Anthropic 对 temperature/top_p/top_k 返回 400）。
  // 上游模型名使用命中条目的映射名；回给客户端的仍是纯计数结果。
  const upstreamBody = { ...body, model: upstreamModel };
  for (const key of ['max_tokens', 'stream', 'temperature', 'top_p', 'top_k']) {
    delete upstreamBody[key];
  }
  const next = withDefaultThinkingDisabled(
    upstreamBody,
    ai,
    'anthropic',
    body,
    'anthropic',
    readThinking,
  );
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
 * 选出 count_tokens 的候选：只保留目标行自身配置了 Anthropic 端点的候选。
 * 模式语义继承 buildChatCandidates：主备忽略客户端名称、按 targets[] 顺序；
 * 常规精确匹配 mappings。无目标 / 无同名 / 全部不可用时仍回退本地估算
 * （count_tokens 不应阻断客户端）。
 */
function collectCountTokensCandidates(aggregate, body, runtime) {
  let candidates;
  try {
    candidates = buildChatCandidates(aggregate, {
      clientModel: body?.model,
      inbound: 'anthropic',
      lookupResource: runtime.lookupResource,
      state: runtime.state,
    });
  } catch {
    // 聚合暂时没有可用目标时仍返回本地估算。
    return [];
  }
  return candidates.filter((candidate) =>
    findEndpointByTypes(candidate.resource.ai, ['anthropic'], candidate.row),
  );
}

/** 发起 count_tokens 上游请求；被 thinking.disabled 拒绝时去字段重试一次。 */
async function fetchCountTokens({
  ai,
  apiKey,
  keyInfo,
  countBody,
  clientHeaders,
  signal,
  endpoint,
  runtime,
}) {
  const fetchCount = (requestBody) =>
    fetchAiUpstream({
      ai,
      apiKey,
      body: requestBody,
      stream: false,
      clientHeaders,
      signal,
      timeoutMs: COUNT_TOKENS_TIMEOUT_MS,
      endpointPath: buildCountTokensEndpointPath(endpoint),
      // count_tokens 始终携带请求体，方法固定 POST，不跟随端点配置的 GET。
      method: 'POST',
      wire: 'anthropic',
      keyInfo,
      fetchImpl: runtime.fetchImpl,
    });
  try {
    return await fetchCount(countBody.body);
  } catch (err) {
    if (!countBody.injected || !isInjectedThinkingRejection(err)) throw err;
    const retryBody = { ...countBody.body };
    delete retryBody.thinking;
    return fetchCount(retryBody);
  }
}

/** 读取并校验上游 input_tokens；无效响应记入负缓存并返回 null。 */
async function readCountTokensResponse(response, metrics, resourceId, runtime) {
  const text = await readResponseText(response, undefined, {
    timeoutMs: COUNT_TOKENS_TIMEOUT_MS,
  });
  metrics.markFirstByte();
  captureUpstreamRequestId(response, metrics);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    runtime.state.markCountTokensUnsupported(resourceId);
    return null;
  }
  const inputTokens = data?.input_tokens;
  if (typeof inputTokens !== 'number' || !Number.isInteger(inputTokens) || inputTokens < 0) {
    runtime.state.markCountTokensUnsupported(resourceId);
    return null;
  }
  return inputTokens;
}

/** 上游 NotFound/MethodNotAllowed/未实现/超时：短时间记住不支持，避免反复等待失败。 */
function countTokensUnsupportedByError(err) {
  const upstreamStatus = err instanceof AiUpstreamError ? err.upstreamStatus : 0;
  return (
    upstreamStatus === 404 ||
    upstreamStatus === 405 ||
    upstreamStatus === 501 ||
    (err instanceof AiUpstreamError && err.status === 504)
  );
}

function finishCountTokens({
  res,
  resource,
  row,
  mapping,
  inputTokens,
  metrics,
  onUpstream,
  onUsage,
}) {
  if (typeof onUpstream === 'function') {
    try {
      onUpstream({
        resource,
        row,
        model: mapping,
        upstreamModel: row.model,
        protocol: 'anthropic',
      });
    } catch {
      /* 访问日志失败不能影响网关响应 */
    }
  }
  metrics.inputTokens = inputTokens;
  reportUsage(onUsage, metrics, { model: mapping, upstreamModel: row.model });
  sendCountTokensResult(res, inputTokens);
}

/** 取第一个启用密钥及日志标识；没有可用密钥返回 null。 */
function resolveCountTokensKey(resource, runtime) {
  if (normalizeAiAuthMode(resource.ai?.auth) === 'none') {
    return { apiKey: '', keyInfo: { id: 0, name: '' } };
  }
  try {
    const entries = runtime.selectUpstreamKeys(resource);
    if (!entries.length) return null;
    const entry = entries[0];
    return { apiKey: entry.key, keyInfo: { id: Number(entry.id), name: String(entry.name || '') } };
  } catch {
    return null;
  }
}

/** 尝试一个目标；返回 true 表示已写出响应，false 表示换下一个候选。 */
function markCountTokenCandidate(candidate, { candidateIndex, mapping, endpoint }) {
  markCandidateSelected(activeAbortTracker(), {
    candidateIndex,
    model: mapping,
    upstreamModel: candidate.row.model,
    resource: candidate.resource,
    protocol: 'anthropic',
    endpointType: endpoint?.type || '',
    includeEndpointType: false,
    targetType: candidate.target?.type || candidate.row.effectiveType || '',
    mode: candidate.mode,
    priority: candidate.target?.priority,
    weight: candidate.target?.weight,
  });
}

async function tryCountTokensResource(candidate, context) {
  const {
    res,
    body,
    clientHeaders,
    signal,
    metrics,
    onUpstream,
    onUsage,
    candidateIndex,
    runtime,
  } = context;
  const { resource, row } = candidate;
  const key = resolveCountTokensKey(resource, runtime);
  if (!key) return false;
  const { apiKey, keyInfo } = key;
  const ai = resource.ai;
  const endpoint = findEndpointByTypes(ai, ['anthropic'], row);
  if (!endpoint) return false;
  const mapping = matchedMappingOf(row, body?.model);
  const countBody = buildCountTokensBody(body, ai, row.model, runtime.readThinking);
  // 候选即将发请求：先补 model/资源/目标归属；count_tokens 沿用 messages 入口不写端点类型。
  markCountTokenCandidate(candidate, { candidateIndex, mapping, endpoint });
  try {
    const response = await fetchCountTokens({
      ai,
      apiKey,
      keyInfo,
      countBody,
      clientHeaders,
      signal,
      endpoint,
      runtime,
    });
    const inputTokens = await readCountTokensResponse(response, metrics, resource.id, runtime);
    if (inputTokens === null) return false;
    finishCountTokens({
      res,
      resource,
      row,
      mapping,
      inputTokens,
      metrics,
      onUpstream,
      onUsage,
    });
    return true;
  } catch (err) {
    if (signal?.aborted) throw err;
    if (countTokensUnsupportedByError(err)) {
      runtime.state.markCountTokensUnsupported(resource.id);
    }
    // 单个上游失败不影响其他候选，全部失败时回退本地估算。
    return false;
  }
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
  runtime,
}) {
  const validationError = validateAnthropicMessagesBody(body, { requireMaxTokens: false });
  if (validationError) {
    sendAnthropicError(res, 400, validationError);
    return;
  }
  const metrics = createUsageMetrics({ isStream: false, requestType: 'count_tokens' });
  const candidates = collectCountTokensCandidates(aggregate, body, runtime);
  for (const [index, candidate] of candidates.entries()) {
    if (signal?.aborted) return;
    if (runtime.state.isCountTokensUnsupported(candidate.resource.id)) continue;
    const done = await tryCountTokensResource(candidate, {
      res,
      body,
      clientHeaders,
      signal,
      metrics,
      onUpstream,
      onUsage,
      candidateIndex: index + 1,
      runtime,
    });
    if (done) return;
  }

  // 无可用上游或全部失败：回退本地估算。估算值不写 input_tokens 列
  // （避免虚增 token 总量），只标 no_usage_from_upstream=true。
  metrics.noUsageFromUpstream = true;
  reportUsage(onUsage, metrics, { model: '' });
  sendCountTokensResult(res, estimateAnthropicTokens(body), { estimated: true });
}
