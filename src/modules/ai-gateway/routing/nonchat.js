import { HttpError } from '../../../infra/errors.js';
import { AI_TTS_RESAVE_REASON_TEXT, ttsResaveReasons } from '../../../shared/ai/protocol/index.js';
import { aiWithRowOverrides } from '../../../shared/ai/models.js';
import { MAX_UPSTREAM_BYTES } from '../constants.js';
import { AiUpstreamError } from '../errors.js';
import { ttsResaveError } from '../providers/tts/config.js';
import { NONCHAT_ENTRIES, buildNonChatCandidates, targetPool } from './candidates.js';
import { attemptNonChatResource } from './nonchat-attempt.js';

/*
 * 迁移诊断的端点来源：行有效端点（空端点=按类型默认，与路由一致）；
 * 旧 volc-tts 结构不产生有效端点，因此额外把原始行/资源级端点传给
 * ttsResaveReasons 识别 legacy_single_provider，避免误放行旧结构。
 */
function ttsRowReasons(resource, row) {
  const view = aiWithRowOverrides(resource.ai, row);
  const resourceEndpoints = Array.isArray(resource.ai?.endpoints) ? resource.ai.endpoints : [];
  const rawEndpoints = row.endpoints.length ? row.endpoints : resourceEndpoints;
  return ttsResaveReasons(view, { rawEndpoints: JSON.stringify(rawEndpoints) });
}

function ttsRowHealthy(resource, row) {
  return (
    Boolean(resource.enabled) && Boolean(row.enabled) && ttsRowReasons(resource, row).length === 0
  );
}

/**
 * TTS 迁移未完成/不可迁移的前置判定（AC-12/AC-14）：
 * 必须在通用 Key 校验与端点过滤之前执行，否则缺 Key 的失败资源会被报成
 * 503、只有旧 volc-tts 或缺少 audio-speech 端点的失败资源会被报成 404。
 * - 只看聚合 targets 内有效且类型为 tts 的目标；
 * - 主备：作用域为全部有效 tts 目标，不按客户端 model 缩小（名称不参与路由）；
 * - 常规：客户端 model 提供时按该行 mappings 精确取作用域；
 * - 作用域内还有健康候选时交给正常路由，由 failover 跳过失败目标；
 * - 否则统一 502 + tts_resource_needs_resave，0 次上游、0 计费。
 */
export function assertTtsResavePreflight(aggregate, model, runtime) {
  const pool = targetPool(aggregate, runtime?.lookupResource);
  const entries = pool.entries.filter((entry) => entry.valid && entry.target.type === 'tts');
  if (!entries.length) return;
  const requested = pool.mode === 'regular' && typeof model === 'string' ? model.trim() : '';
  const scoped = requested
    ? entries.filter((entry) => entry.row.mappings.includes(requested))
    : entries;
  if (!scoped.length) return;
  const failed = scoped.filter(({ resource, row }) => ttsRowReasons(resource, row).length > 0);
  if (!failed.length) return;
  if (scoped.some(({ resource, row }) => ttsRowHealthy(resource, row))) return;
  const reasons = [...new Set(failed.flatMap(({ resource, row }) => ttsRowReasons(resource, row)))];
  throw ttsResaveError(reasons.map((code) => AI_TTS_RESAVE_REASON_TEXT[code] || code).join('、'));
}

function acceptedTypesOf(endpointTypes, endpointType) {
  const list =
    Array.isArray(endpointTypes) && endpointTypes.length ? endpointTypes : [endpointType];
  return list.filter(Boolean);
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
    fixedRow = null,
    checkBudget = true,
    runtime,
  } = options;
  const acceptedEndpointTypes = acceptedTypesOf(endpointTypes, endpointType);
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
    fixedRow,
    checkBudget,
    runtime,
    acceptedEndpointTypes,
    budgetBlock: null,
    lastError: null,
    attemptedUpstream: false,
    stopAll: false,
    list: [],
  };
}

/** 视频查询/下载由签名载荷固定资源+行：补齐目标归属与模式供日志使用。 */
function fixedCandidate(ctx) {
  const pool = targetPool(ctx.aggregate, ctx.runtime?.lookupResource);
  const found = pool.entries.find(
    (entry) =>
      entry.valid &&
      entry.resource.id === Number(ctx.fixedResource?.id) &&
      entry.row.index === Number(ctx.fixedRow?.index),
  );
  return {
    resource: ctx.fixedResource,
    row: ctx.fixedRow,
    target: found?.target || {
      resourceId: Number(ctx.fixedResource?.id) || 0,
      model: ctx.fixedRow?.model || '',
      type: ctx.fixedRow?.effectiveType || '',
      priority: 10,
      weight: 10,
    },
    mode: pool.mode,
  };
}

function resolveNonChatList(ctx) {
  if (ctx.fixedResource) return [fixedCandidate(ctx)];
  return buildNonChatCandidates(ctx.aggregate, {
    model: ctx.model,
    types: ctx.modelTypes,
    endpointTypes: ctx.acceptedEndpointTypes,
    entryLabel: ctx.entryLabel,
    now: ctx.runtime.now(),
    lookupResource: ctx.runtime.lookupResource,
    state: ctx.runtime.state,
  });
}

/**
 * 主备名称不参与路由：启用 Key 全部冷却/解密失败属于池级不可用（T-08），
 * 改写为与 chat `throwFailoverExhausted` 一致的池级文案，不点名单个资源；
 * 常规模式保留资源级文案。仅替换 message，状态码与 retryable 原样保留。
 */
function poolKeyUnavailableError(ctx) {
  const { lastError } = ctx;
  if (ctx.list[0]?.mode !== 'primary_backup' || ctx.attemptedUpstream) return null;
  if (!(lastError instanceof AiUpstreamError) || lastError.status !== 503) return null;
  if (!lastError.message.includes('没有可用的上游密钥')) return null;
  return new AiUpstreamError(`该聚合的${ctx.entryLabel}模型当前均不可用`, {
    status: lastError.status,
    upstreamStatus: lastError.upstreamStatus,
    retryable: lastError.retryable,
    detail: lastError.detail,
    headers: lastError.extra?.headers || null,
    errorExtra: lastError.extra?.error || null,
  });
}

function finalNonChatError(ctx) {
  // 目标级 TTS 迁移错误可跳过；全部候选都如此时原样返回 502 + 错误码。
  if (ctx.lastError instanceof HttpError) throw ctx.lastError;
  if (ctx.budgetBlock && !(ctx.lastError instanceof AiUpstreamError)) {
    throw ctx.runtime.budgetHttpError(ctx.budgetBlock);
  }
  const poolKeyError = poolKeyUnavailableError(ctx);
  if (poolKeyError) throw poolKeyError;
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
  if (ctx.budgetBlock) throw ctx.runtime.budgetHttpError(ctx.budgetBlock);
  throw new AiUpstreamError('所有 AI 模型上游均不可用', { status: 502, retryable: true });
}

/**
 * 非对话请求的故障转移：复用聚合预算、多 Key、冷却与两种模式语义；
 * 请求体按 JSON 或原始字节转发，不经过 JSON.stringify。
 */
export async function requestNonChatWithFailover(aggregate, options = {}) {
  const ctx = createNonChatContext(aggregate, options);
  if (!ctx.runtime) throw new Error('requestNonChatWithFailover 需要注入 gateway runtime');
  if (ctx.checkBudget) ctx.runtime.assertAggregateBudget(aggregate);
  // 迁移未完成的前置判定放在预算之后、Key/端点过滤之前：预算 429 仍然优先，
  // 失败目标不会先被解析成 503/404。
  if (typeof ctx.preflightCandidates === 'function') ctx.preflightCandidates();

  ctx.list = resolveNonChatList(ctx);
  for (const [index, candidate] of ctx.list.entries()) {
    const outcome = await attemptNonChatResource(ctx, candidate, index + 1);
    if (outcome) return outcome;
    if (ctx.stopAll) break;
  }
  return finalNonChatError(ctx);
}

export { NONCHAT_ENTRIES };
