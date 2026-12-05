import { HttpError } from '../../../infra/errors.js';
import { normalizeAiAuthMode } from '../../../shared/ai/protocol/index.js';
import { activeAbortTracker, markCandidateSelected } from '../abort-tracker.js';
import { UPSTREAM_TIMEOUT_MS } from '../constants.js';
import { AiUpstreamError } from '../errors.js';
import { fetchAiUpstreamRaw, sanitizeUpstreamError, upstreamRedactValues } from '../http.js';
import { findEndpointByTypes } from './candidates.js';
import { aiWithRowOverrides, matchedMappingOf } from '../../../shared/ai/models.js';

function resourceKeyEntries(resource, runtime) {
  const ai = resource.ai;
  if (normalizeAiAuthMode(ai?.auth) === 'none') {
    return { useMultiKey: false, keyEntries: [{ id: 'none', key: '' }] };
  }
  const keyEntries = runtime.selectUpstreamKeys(resource);
  if (!keyEntries.length) {
    throw new AiUpstreamError(
      `AI 模型「${resource.name}」没有可用的上游密钥（未配置、已停用或全部冷却）`,
      { status: 503, retryable: true },
    );
  }
  return { useMultiKey: true, keyEntries };
}

/*
 * 原始字节入口（ASR multipart）按选中资源准备请求体：
 * first/weighted 下客户端 model 可能只是任意字符串，不能原样透传给上游；
 * JSON 入口则统一覆盖 model 为命中条目的上游模型名。
 */
function resolveNonChatBody(ctx, resource, row) {
  const upstreamModel = row?.model || '';
  const resolvedRawBody =
    typeof ctx.prepareRawBody === 'function' ? ctx.prepareRawBody(resource, row) : ctx.rawBody;
  const body = ctx.body;
  const upstreamBody =
    resolvedRawBody != null
      ? resolvedRawBody
      : body && typeof body === 'object'
        ? JSON.stringify({ ...body, model: upstreamModel })
        : body;
  return { resolvedRawBody, upstreamBody };
}

function resolveNonChatAttemptRequest(ctx, resource, row, endpoint, apiKey, payload) {
  // 火山 TTS 需要按端点重建请求体与鉴权头（X-Api-Key，无 Authorization）；
  // 其他入口保持原有透传逻辑。ai 取命中条目的有效视图（上游名/typeConfig）。
  const ai = aiWithRowOverrides(resource.ai, row);
  const prepared =
    typeof ctx.prepareUpstreamRequest === 'function'
      ? ctx.prepareUpstreamRequest({ resource, endpoint, ai, apiKey, row })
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
    keyInfo:
      keyEntry?.id === 'none'
        ? { id: 0, name: '' }
        : keyEntry
          ? { id: Number(keyEntry.id), name: String(keyEntry.name || '') }
          : null,
    fetchImpl: ctx.runtime.fetchImpl,
  };
}

function reportNonChatAttemptSuccess(ctx, candidate, endpoint, keyInfo, keyEntry) {
  const { resource, row, target, mode } = candidate;
  ctx.runtime.state.clearCooldown(resource.id);
  if (keyInfo.useMultiKey) ctx.runtime.markUpstreamKeySuccess(resource.id, keyEntry);
  if (typeof ctx.onUpstream === 'function') {
    try {
      ctx.onUpstream({
        resource,
        row,
        model: matchedMappingOf(row, ctx.model),
        upstreamModel: row?.model || '',
        protocol: 'openai',
        endpointType: endpoint.type,
        targetType: target?.type || row?.effectiveType || '',
        mode,
        priority: target?.priority,
        weight: target?.weight,
      });
    } catch {
      /* 访问日志失败不能影响网关响应 */
    }
  }
}

async function performNonChatAttempt(ctx, candidate, keyEntry, payload) {
  const { resource, row, endpoint, keyInfo } = candidate;
  const apiKey = keyEntry.key;
  ctx.attemptedUpstream = true;
  const attemptStartedAt = Date.now();
  const attemptTimeoutMs = ctx.timeoutMs || UPSTREAM_TIMEOUT_MS;
  const request = resolveNonChatAttemptRequest(ctx, resource, row, endpoint, apiKey, payload);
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
          ai: aiWithRowOverrides(resource.ai, row),
          row,
          apiKey,
          signal: ctx.signal,
          // 响应体读取与上游请求共用同一个总超时，避免只限制响应头。
          timeoutMs: remainingAttemptMs(attemptStartedAt, attemptTimeoutMs),
        })
      : undefined;
  reportNonChatAttemptSuccess(ctx, candidate, endpoint, keyInfo, keyEntry);
  return {
    response,
    resource,
    apiKey,
    endpoint,
    row,
    target: candidate.target,
    mode: candidate.mode,
    upstreamBody: payload.upstreamBody,
    model: matchedMappingOf(row, ctx.model),
    upstreamModel: row?.model || '',
    result,
  };
}

async function runNonChatKeyAttempts(ctx, target, payload) {
  const { resource, keyInfo } = target;
  let modelFailed = false;
  for (const keyEntry of keyInfo.keyEntries) {
    try {
      const outcome = await performNonChatAttempt(ctx, target, keyEntry, payload);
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
          ctx.runtime.markUpstreamKeyFailure(resource.id, keyEntry, err.upstreamStatus);
        }
        continue;
      }
      ctx.lastError = err;
      if (keyInfo.useMultiKey) ctx.runtime.markUpstreamKeyFailure(resource.id, keyEntry, 0);
    }
  }
  return { outcome: null, modelFailed };
}

/** 目标级 TTS 迁移未完成错误：可跳过该目标继续尝试，不中止整个请求。 */
function isSkippableTtsResave(err) {
  return err instanceof HttpError && err.extra?.error?.code === 'tts_resource_needs_resave';
}

export async function attemptNonChatResource(ctx, candidate, candidateIndex = 1) {
  if (ctx.signal?.aborted) throw new HttpError(499, '客户端已断开');
  const { resource, row } = candidate;
  const ai = resource.ai;
  const endpoint = findEndpointByTypes(ai, ctx.acceptedEndpointTypes, row);
  if (!endpoint) return null;

  if (typeof ctx.validateResource === 'function') {
    try {
      ctx.validateResource(resource, row);
    } catch (err) {
      // 迁移未完成是单目标问题（前置检查已确认作用域内有健康目标）：
      // 跳过该目标继续尝试；请求参数类 400/413 仍立即中止。
      if (!isSkippableTtsResave(err)) throw err;
      ctx.lastError = err;
      return null;
    }
  }

  let keyInfo;
  try {
    keyInfo = resourceKeyEntries(resource, ctx.runtime);
  } catch (err) {
    ctx.lastError = err;
    return null;
  }

  // 候选即将发请求：先补 model/资源/目标归属，失败/断开的 499 行也能定位上游。
  markCandidateSelected(activeAbortTracker(), {
    candidateIndex,
    model: matchedMappingOf(row, ctx.model),
    upstreamModel: row.model,
    resource,
    protocol: 'openai',
    endpointType: endpoint.type,
    includeEndpointType: true,
    targetType: candidate.target?.type || row.effectiveType || '',
    mode: candidate.mode,
    priority: candidate.target?.priority,
    weight: candidate.target?.weight,
  });
  const payload = resolveNonChatBody(ctx, resource, row);
  const target = { ...candidate, endpoint, keyInfo };
  const { outcome, modelFailed } = await runNonChatKeyAttempts(ctx, target, payload);
  if (outcome) return outcome;
  if (ctx.stopAll) return null;
  if (modelFailed) {
    const status = ctx.lastError instanceof AiUpstreamError ? ctx.lastError.upstreamStatus : 0;
    ctx.runtime.state.markCooldown(resource.id, status);
  }
  return null;
}
