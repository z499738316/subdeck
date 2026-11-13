import { HttpError } from '../../../errors.js';
import { AI_TTS_RESAVE_REASON_TEXT } from '../../../shared/ai/protocol/index.js';
import { MAX_UPSTREAM_BYTES, assertNonChatAggregateBudget } from '../constants.js';
import { AiUpstreamError } from '../errors.js';
import { ttsResaveError } from '../providers/tts/config.js';
import { budgetHttpError } from '../usage/index.js';
import {
  NONCHAT_ENTRIES,
  enabledAiResources,
  findEndpointByTypes,
  isAiResourceReady,
  isNormalStrategy,
  normalizeClientModel,
  orderByModelIds,
  resolveNonChatCandidates,
  resourceModelType,
} from './candidates.js';
import { attemptNonChatResource } from './nonchat-attempt.js';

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
    (resource) => resource.enabled && resourceModelType(resource) === 'tts',
  );
  if (!pool.length) return;
  const scoped = ttsPreflightScope(aggregate, pool, model);
  if (!scoped.length) return;
  const failed = scoped.filter((resource) => resource?.ai?.ttsResave?.needed === true);
  if (!failed.length) return;
  if (hasHealthyTtsCandidate(scoped)) return;
  const reasons = [...new Set(failed.flatMap((resource) => resource.ai.ttsResave.reasons || []))];
  throw ttsResaveError(reasons.map((code) => AI_TTS_RESAVE_REASON_TEXT[code] || code).join('、'));
}

function ttsPreflightScope(aggregate, pool, model) {
  if (!isNormalStrategy(aggregate)) return pool;
  const requested = normalizeClientModel(model);
  if (!requested) return [];
  return pool.filter((resource) => String(resource?.ai?.model || '').trim() === requested);
}

function hasHealthyTtsCandidate(scoped) {
  return scoped.some(
    (resource) =>
      resource?.ai?.ttsResave?.needed !== true &&
      Boolean(findEndpointByTypes(resource.ai, NONCHAT_ENTRIES.tts.endpointTypes)) &&
      isAiResourceReady(resource),
  );
}

function createNonChatContext(aggregate, options) {
  const {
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
  } = options;
  const acceptedEndpointTypes = (
    Array.isArray(endpointTypes) && endpointTypes.length ? endpointTypes : [endpointType]
  ).filter(Boolean);
  return {
    aggregate,
    model,
    modelTypes,
    entryLabel,
    body,
    rawBody,
    prepareRawBody,
    prepareUpstreamRequest,
    processUpstreamResponse,
    contentType,
    method,
    endpointPath,
    signal,
    clientHeaders,
    timeoutMs,
    maxResponseBytes,
    onUpstream,
    validateResource,
    preflightCandidates,
    fixedResource,
    checkBudget,
    acceptedEndpointTypes,
    budgetBlock: null,
    lastError: null,
    attemptedUpstream: false,
    stopAll: false,
    list: [],
  };
}

function resolveNonChatList(ctx) {
  let list = ctx.fixedResource
    ? [ctx.fixedResource]
    : resolveNonChatCandidates(ctx.aggregate, {
        model: ctx.model,
        modelTypes: ctx.modelTypes,
        endpointTypes: ctx.acceptedEndpointTypes,
        entryLabel: ctx.entryLabel,
      });
  if (!ctx.fixedResource && ctx.aggregate?.config?.failover === false) {
    list = list.slice(0, 1);
  }
  return list;
}

function finalNonChatError(ctx) {
  if (ctx.budgetBlock && !(ctx.lastError instanceof AiUpstreamError)) {
    throw budgetHttpError(ctx.budgetBlock);
  }
  if (ctx.lastError instanceof AiUpstreamError) {
    const { lastError } = ctx;
    const message =
      ctx.list.length > 1 && lastError.retryable !== false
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
  if (!ctx.attemptedUpstream) {
    throw new HttpError(404, `该聚合未配置${ctx.entryLabel}模型`);
  }
  if (ctx.budgetBlock) throw budgetHttpError(ctx.budgetBlock);
  throw new AiUpstreamError('所有 AI 模型上游均不可用', { status: 502, retryable: true });
}

/**
 * 非对话请求的故障转移：复用聚合/模型预算、多 Key、冷却与 failover 语义；
 * 请求体按 JSON 或原始字节转发，不经过 JSON.stringify。
 */
export async function requestNonChatWithFailover(aggregate, options = {}) {
  const ctx = createNonChatContext(aggregate, options);
  if (ctx.checkBudget) assertNonChatAggregateBudget(aggregate);
  // 迁移未完成的前置判定放在预算之后、Key/端点过滤之前：预算 429 仍然优先，
  // 失败资源不会先被解析成 503/404。
  if (typeof ctx.preflightCandidates === 'function') ctx.preflightCandidates();

  ctx.list = resolveNonChatList(ctx);
  for (const [index, resource] of ctx.list.entries()) {
    const outcome = await attemptNonChatResource(ctx, resource, index + 1);
    if (outcome) return outcome;
    if (ctx.stopAll) break;
  }
  return finalNonChatError(ctx);
}
