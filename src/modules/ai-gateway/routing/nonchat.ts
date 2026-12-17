import { HttpError } from '../../../infra/errors.js';
import { MAX_UPSTREAM_BYTES } from '../constants.js';
import { runtimeTimeout } from '../http.js';
import { AiUpstreamError } from '../errors.js';
import { NONCHAT_ENTRIES, buildNonChatCandidates, targetPool } from './candidates.js';
import { planAttributionCandidates, recordAttributionSkipped } from '../attribution-tracker.js';
import { attemptNonChatResource } from './nonchat-attempt.js';
import type { AiModelResource, AiModelRow } from '../../../types/ai.js';

/** 资源视图：lookupResource 注入的资源对象里本文件读取的字段。 */
interface CandidateResource {
  id?: unknown;
  name?: unknown;
  enabled?: unknown;
  ai?: AiModelResource | null;
}

/** 候选目标视图（日志/归属字段）。 */
interface CandidateTarget {
  resourceId?: unknown;
  model?: unknown;
  type?: unknown;
  priority?: unknown;
  weight?: unknown;
}

/** 非对话候选：与 routing/nonchat-attempt 的入参结构一致。 */
interface NonChatCandidate {
  resource: CandidateResource;
  row: AiModelRow;
  target?: CandidateTarget | null;
  mode: string;
}

/** 冷却/计数 runtime seam：只声明非对话编排实际调用的成员。 */
interface NonChatRuntimeView {
  lookupResource?: unknown;
  now(): number;
  state: {
    getCooldownUntil(id: unknown): number;
    nextRandom(): number;
    clearCooldown(resourceId: unknown): unknown;
    markCooldown(resourceId: unknown, status: number): unknown;
  };
  assertAggregateBudget(aggregate: unknown): unknown;
  budgetHttpError(block: unknown): unknown;
}

/** 非对话请求选项：handlers/providers 按既有字段传入。 */
interface RequestNonChatOptions {
  model?: unknown;
  modelTypes?: unknown;
  endpointType?: unknown;
  endpointTypes?: unknown;
  entryLabel?: string;
  body?: unknown;
  rawBody?: unknown;
  prepareRawBody?: unknown;
  prepareUpstreamRequest?: unknown;
  processUpstreamResponse?: unknown;
  contentType?: string;
  method?: string;
  endpointPath?: string;
  signal?: AbortSignal | null;
  clientHeaders?: Record<string, string | string[] | undefined>;
  timeoutMs?: number;
  maxResponseBytes?: number;
  onUpstream?: unknown;
  validateResource?: unknown;
  fixedResource?: unknown;
  fixedRow?: AiModelRow | null;
  checkBudget?: boolean;
  runtime?: unknown;
}

/** 非对话请求上下文：预算/候选/重试状态。 */
interface NonChatContext {
  aggregate: unknown;
  model: unknown;
  modelTypes: unknown;
  entryLabel: string | undefined;
  body: unknown;
  rawBody: unknown;
  prepareRawBody: unknown;
  prepareUpstreamRequest: unknown;
  processUpstreamResponse: unknown;
  contentType: string;
  method: string;
  endpointPath: string;
  signal?: AbortSignal | null;
  clientHeaders: Record<string, string | string[] | undefined>;
  timeoutMs?: number;
  maxResponseBytes: number;
  onUpstream?: unknown;
  validateResource?: unknown;
  fixedResource?: unknown;
  fixedRow?: AiModelRow | null;
  checkBudget: boolean;
  runtime: NonChatRuntimeView;
  acceptedEndpointTypes: unknown[];
  budgetBlock: unknown;
  lastError: unknown;
  attemptedUpstream: boolean;
  stopAll: boolean;
  list: NonChatCandidate[];
}

function acceptedTypesOf(endpointTypes: unknown, endpointType: unknown) {
  const list =
    Array.isArray(endpointTypes) && endpointTypes.length ? endpointTypes : [endpointType];
  return list.filter(Boolean);
}

function nonChatTimeout(options: RequestNonChatOptions) {
  const override = runtimeTimeout(options.runtime, 'nonChat', 0);
  return override > 0 ? override : options.timeoutMs;
}

function createNonChatContext(aggregate: unknown, options: RequestNonChatOptions): NonChatContext {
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
    maxResponseBytes = MAX_UPSTREAM_BYTES,
    onUpstream,
    validateResource,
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
    timeoutMs: nonChatTimeout(options),
    maxResponseBytes,
    onUpstream,
    validateResource,
    fixedResource,
    fixedRow,
    checkBudget,
    runtime: runtime as NonChatRuntimeView, // 注入 runtime；调用方使用前做非空检查
    acceptedEndpointTypes,
    budgetBlock: null,
    lastError: null,
    attemptedUpstream: false,
    stopAll: false,
    list: [],
  };
}

/** 视频查询/下载由签名载荷固定资源+行：补齐目标归属与模式供日志使用。 */
function fixedCandidate(ctx: NonChatContext): NonChatCandidate {
  const pool = targetPool(ctx.aggregate, ctx.runtime?.lookupResource);
  const fixedId = Number((ctx.fixedResource as { id?: unknown } | null)?.id);
  const fixedIndex = Number(ctx.fixedRow?.index);
  const found = pool.entries.find(
    (entry) => entry.valid && entry.resource?.id === fixedId && entry.row?.index === fixedIndex,
  );
  const fixedRow = ctx.fixedRow as AiModelRow;
  return {
    // 边界：固定资源来自视频签名校验结果（lookupResource 返回的 ai_model 行）。
    resource: ctx.fixedResource as CandidateResource,
    row: fixedRow,
    target: found?.target || {
      resourceId: Number((ctx.fixedResource as { id?: unknown } | null)?.id) || 0,
      model: fixedRow?.model || '',
      type: fixedRow?.effectiveType || '',
      priority: 10,
      weight: 10,
    },
    mode: pool.mode,
  };
}

function resolveNonChatList(ctx: NonChatContext): NonChatCandidate[] {
  if (ctx.fixedResource) return [fixedCandidate(ctx)];
  return buildNonChatCandidates(ctx.aggregate, {
    model: ctx.model,
    types: ctx.modelTypes as ReadonlyArray<unknown> | undefined,
    endpointTypes: ctx.acceptedEndpointTypes,
    entryLabel: ctx.entryLabel,
    now: ctx.runtime.now(),
    lookupResource: ctx.runtime.lookupResource,
    state: ctx.runtime.state,
    onSkipped: (entry, reason) =>
      recordAttributionSkipped(entry, reason, { clientModel: ctx.model }),
  });
}

/**
 * 主备名称不参与路由：启用 Key 全部冷却/解密失败属于池级不可用（T-08），
 * 改写为与 chat `throwFailoverExhausted` 一致的池级文案，不点名单个资源；
 * 常规模式保留资源级文案。仅替换 message，状态码与 retryable 原样保留。
 */
function poolKeyUnavailableError(ctx: NonChatContext) {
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

function finalNonChatError(ctx: NonChatContext): never {
  // 常规配置错误（含 TTS 配置不合法）保持原状态码与错误体。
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
export async function requestNonChatWithFailover(
  aggregate: unknown,
  options: RequestNonChatOptions = {},
) {
  const ctx = createNonChatContext(aggregate, options);
  if (!ctx.runtime) throw new Error('requestNonChatWithFailover 需要注入 gateway runtime');
  if (ctx.checkBudget) ctx.runtime.assertAggregateBudget(aggregate);
  ctx.list = resolveNonChatList(ctx);
  planAttributionCandidates(ctx.list, { clientModel: ctx.model });
  for (const [index, candidate] of ctx.list.entries()) {
    const outcome = await attemptNonChatResource(ctx, candidate, index + 1);
    if (outcome) return outcome;
    if (ctx.stopAll) break;
  }
  return finalNonChatError(ctx);
}

export { NONCHAT_ENTRIES };
