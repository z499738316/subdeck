import { HttpError } from '../../../errors.js';
import { normalizeAiAuthMode } from '../../../shared/ai/protocol/index.js';
import { activeAbortTracker, markCandidateSelected } from '../abort-tracker.js';
import { UPSTREAM_TIMEOUT_MS } from '../constants.js';
import { AiUpstreamError } from '../errors.js';
import {
  fetchAiUpstreamRaw,
  resourceKey,
  sanitizeUpstreamError,
  upstreamRedactValues,
} from '../http.js';
import { clearCooldown, markCooldown } from '../state.js';
import {
  hasEnabledExtraKeys,
  markUpstreamKeyFailure,
  markUpstreamKeySuccess,
  selectUpstreamKeys,
} from '../upstream-keys.js';
import { checkBudgetScope, tokenBudgetAppliesToModel } from '../usage/index.js';
import { findEndpointByTypes } from './candidates.js';

function resourceKeyEntries(resource) {
  const ai = resource.ai;
  const useMultiKey = normalizeAiAuthMode(ai?.auth) !== 'none' && hasEnabledExtraKeys(resource.id);
  if (!useMultiKey) {
    return {
      useMultiKey: false,
      keyEntries: [{ id: 'default', key: resourceKey(resource), isDefault: true }],
    };
  }
  const keyEntries = selectUpstreamKeys(resource);
  if (!keyEntries.length) {
    throw new AiUpstreamError(`AI 模型「${resource.name}」的所有上游密钥均在冷却中`, {
      status: 503,
      retryable: true,
    });
  }
  return { useMultiKey: true, keyEntries };
}

function passesNonChatModelBudget(ctx, resource, ai) {
  if (!ctx.checkBudget) return true;
  const modelBlock = checkBudgetScope({
    scopeType: 'model',
    scopeId: resource.id,
    name: resource.name,
    budget: ai.budget,
    tokenBudget: tokenBudgetAppliesToModel(resource),
  });
  if (!modelBlock) return true;
  ctx.budgetBlock = ctx.budgetBlock || modelBlock;
  return false;
}

/*
 * 原始字节入口（ASR multipart）按选中资源准备请求体：
 * first/weighted 下客户端 model 可能只是任意字符串，不能原样透传给上游；
 * JSON 入口则统一覆盖 model 为所选资源的 ai.model。
 */
function resolveNonChatBody(ctx, resource) {
  const resolvedRawBody =
    typeof ctx.prepareRawBody === 'function' ? ctx.prepareRawBody(resource) : ctx.rawBody;
  const body = ctx.body;
  const upstreamBody =
    resolvedRawBody != null
      ? resolvedRawBody
      : body && typeof body === 'object'
        ? JSON.stringify({ ...body, model: resource.ai.model })
        : body;
  return { resolvedRawBody, upstreamBody };
}

function resolveNonChatAttemptRequest(ctx, resource, endpoint, apiKey, payload) {
  // 火山 TTS 需要按端点重建请求体与鉴权头（X-Api-Key，无 Authorization）；
  // 其他入口保持原有透传逻辑。
  const prepared =
    typeof ctx.prepareUpstreamRequest === 'function'
      ? ctx.prepareUpstreamRequest({ resource, endpoint, ai: resource.ai, apiKey })
      : null;
  const requestBody =
    prepared && prepared.body !== undefined ? prepared.body : payload.upstreamBody;
  const requestContentType =
    prepared && prepared.contentType
      ? prepared.contentType
      : payload.resolvedRawBody != null
        ? ctx.contentType
        : 'application/json';
  return { prepared, requestBody, requestContentType };
}

function remainingAttemptMs(attemptStartedAt, attemptTimeoutMs) {
  return Math.max(1, attemptTimeoutMs - (Date.now() - attemptStartedAt));
}

function nonChatFetchArguments(
  ctx,
  resource,
  endpoint,
  keyEntry,
  { prepared, requestBody, requestContentType, attemptStartedAt, attemptTimeoutMs },
) {
  return {
    ai: resource.ai,
    apiKey: keyEntry.key,
    body: requestBody,
    contentType: requestContentType,
    clientHeaders: ctx.clientHeaders,
    signal: ctx.signal,
    timeoutMs: remainingAttemptMs(attemptStartedAt, attemptTimeoutMs),
    maxResponseBytes: ctx.maxResponseBytes,
    // 适配器可覆盖路径（Azure 的 deployment / api-version 必须拼在 URL 上）。
    endpointPath: prepared?.endpointPath || ctx.endpointPath || endpoint.path,
    method: ctx.method || endpoint.method || 'POST',
    headers: prepared?.headers || null,
    authorization: prepared ? prepared.authorization !== false : true,
    authFailureHint: prepared?.authFailureHint || '',
    badGatewayStatuses: prepared?.badGatewayStatuses || null,
    statusMap: prepared?.statusMap || null,
  };
}

function reportNonChatAttemptSuccess(ctx, resource, endpoint, keyInfo, keyEntry) {
  clearCooldown(resource.id);
  if (keyInfo.useMultiKey) markUpstreamKeySuccess(resource.id, keyEntry);
  if (typeof ctx.onUpstream === 'function') {
    try {
      ctx.onUpstream({
        resource,
        model: resource.ai.model,
        protocol: 'openai',
        endpointType: endpoint.type,
      });
    } catch {
      /* 访问日志失败不能影响网关响应 */
    }
  }
}

async function performNonChatAttempt(ctx, resource, endpoint, keyInfo, keyEntry, payload) {
  const apiKey = keyEntry.key;
  ctx.attemptedUpstream = true;
  const attemptStartedAt = Date.now();
  const attemptTimeoutMs = ctx.timeoutMs || UPSTREAM_TIMEOUT_MS;
  const request = resolveNonChatAttemptRequest(ctx, resource, endpoint, apiKey, payload);
  const response = await fetchAiUpstreamRaw(
    nonChatFetchArguments(ctx, resource, endpoint, keyEntry, {
      ...request,
      attemptStartedAt,
      attemptTimeoutMs,
    }),
  );
  const result =
    typeof ctx.processUpstreamResponse === 'function'
      ? await ctx.processUpstreamResponse({
          response,
          resource,
          endpoint,
          ai: resource.ai,
          apiKey,
          signal: ctx.signal,
          // 响应体读取与上游请求共用同一个总超时，避免只限制响应头。
          timeoutMs: remainingAttemptMs(attemptStartedAt, attemptTimeoutMs),
        })
      : undefined;
  reportNonChatAttemptSuccess(ctx, resource, endpoint, keyInfo, keyEntry);
  return {
    response,
    resource,
    apiKey,
    endpoint,
    upstreamBody: payload.upstreamBody,
    result,
  };
}

async function runNonChatKeyAttempts(ctx, resource, endpoint, keyInfo, payload) {
  let modelFailed = false;
  for (const keyEntry of keyInfo.keyEntries) {
    try {
      const outcome = await performNonChatAttempt(
        ctx,
        resource,
        endpoint,
        keyInfo,
        keyEntry,
        payload,
      );
      return { outcome, modelFailed: false };
    } catch (err) {
      if (ctx.signal?.aborted) throw err;
      modelFailed = true;
      if (err instanceof HttpError) {
        ctx.lastError = new AiUpstreamError(
          sanitizeUpstreamError(err.message, [], upstreamRedactValues(resource.ai)),
          {
            status: 502,
            retryable: true,
            errorExtra: err.extra?.error || null,
          },
        );
        break;
      }
      if (err instanceof AiUpstreamError) {
        ctx.lastError = err;
        if (err.retryable === false) {
          ctx.stopAll = true;
          break;
        }
        if (keyInfo.useMultiKey) {
          markUpstreamKeyFailure(resource.id, keyEntry, err.upstreamStatus);
        }
        continue;
      }
      ctx.lastError = err;
      if (keyInfo.useMultiKey) markUpstreamKeyFailure(resource.id, keyEntry, 0);
    }
  }
  return { outcome: null, modelFailed };
}

export async function attemptNonChatResource(ctx, resource, candidateIndex = 1) {
  if (ctx.signal?.aborted) throw new HttpError(499, '客户端已断开');
  const ai = resource.ai;
  const endpoint = findEndpointByTypes(ai, ctx.acceptedEndpointTypes);
  if (!endpoint) return null;

  if (!passesNonChatModelBudget(ctx, resource, ai)) return null;

  if (typeof ctx.validateResource === 'function') {
    ctx.validateResource(resource);
  }

  let keyInfo;
  try {
    keyInfo = resourceKeyEntries(resource);
  } catch (err) {
    ctx.lastError = err;
    return null;
  }

  // 候选即将发请求：先补 model/资源归属，失败/断开的 499 行也能定位上游。
  markCandidateSelected(activeAbortTracker(), {
    candidateIndex,
    model: ai.model,
    resource,
    protocol: 'openai',
    endpointType: endpoint.type,
    includeEndpointType: true,
  });
  const payload = resolveNonChatBody(ctx, resource);
  const { outcome, modelFailed } = await runNonChatKeyAttempts(
    ctx,
    resource,
    endpoint,
    keyInfo,
    payload,
  );
  if (outcome) return outcome;
  if (ctx.stopAll) return null;
  if (modelFailed) {
    const status = ctx.lastError instanceof AiUpstreamError ? ctx.lastError.upstreamStatus : 0;
    markCooldown(resource.id, status);
  }
  return null;
}
