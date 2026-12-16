import { HttpError } from '../../../infra/errors.js';
import { AI_TTS_RESAVE_REASON_TEXT, ttsResaveReasons } from '../../../shared/ai/protocol/index.js';
import { aiWithRowOverrides } from '../../../shared/ai/models.js';
import { MAX_UPSTREAM_BYTES } from '../constants.js';
import { runtimeTimeout } from '../http.js';
import { AiUpstreamError } from '../errors.js';
import { ttsResaveError } from '../providers/tts/config.js';
import { NONCHAT_ENTRIES, buildNonChatCandidates, targetPool } from './candidates.js';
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
  preflightCandidates?: unknown;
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
  preflightCandidates?: unknown;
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

/** 原因码文案查表（键来自共享包的固定枚举）。 */
const TTS_RESAVE_REASON_TEXT: Record<string, string> = AI_TTS_RESAVE_REASON_TEXT;

/*
 * 迁移诊断的端点来源：行有效端点（空端点=按类型默认，与路由一致）；
 * 旧 volc-tts 结构不产生有效端点，因此额外把原始行/资源级端点传给
 * ttsResaveReasons 识别 legacy_single_provider，避免误放行旧结构。
 */
function ttsRowReasons(resource: CandidateResource, row: AiModelRow) {
  const view = aiWithRowOverrides(resource.ai, row);
  const resourceEndpoints = Array.isArray(resource.ai?.endpoints) ? resource.ai.endpoints : [];
  const rawEndpoints = row.endpoints.length ? row.endpoints : resourceEndpoints;
  return ttsResaveReasons(view, { rawEndpoints: JSON.stringify(rawEndpoints) });
}

function ttsRowHealthy(resource: CandidateResource, row: AiModelRow) {
  return (
    Boolean(resource.enabled) && Boolean(row.enabled) && ttsRowReasons(resource, row).length === 0
  );
}

/** 目标池条目与通过 resolveTargetRow 的条目（resource/row 必然存在）。 */
type PoolEntry = ReturnType<typeof targetPool>['entries'][number];
type ValidPoolEntry = PoolEntry & { resource: CandidateResource; row: AiModelRow };

function isValidEntry(entry: PoolEntry): entry is ValidPoolEntry {
  return entry.valid && entry.resource !== null && entry.row != null;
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
export function assertTtsResavePreflight(aggregate: unknown, model: unknown, runtime: unknown) {
  const runtimeView = runtime as { lookupResource?: unknown } | null | undefined;
  const pool = targetPool(aggregate, runtimeView?.lookupResource);
  const entries = pool.entries.filter(
    (entry): entry is ValidPoolEntry =>
      entry.valid && entry.target.type === 'tts' && isValidEntry(entry),
  );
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
  throw ttsResaveError(reasons.map((code) => TTS_RESAVE_REASON_TEXT[code] || code).join('、'));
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
    timeoutMs: nonChatTimeout(options),
    maxResponseBytes,
    onUpstream,
    validateResource,
    preflightCandidates,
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
export async function requestNonChatWithFailover(
  aggregate: unknown,
  options: RequestNonChatOptions = {},
) {
  const ctx = createNonChatContext(aggregate, options);
  if (!ctx.runtime) throw new Error('requestNonChatWithFailover 需要注入 gateway runtime');
  if (ctx.checkBudget) ctx.runtime.assertAggregateBudget(aggregate);
  // 迁移未完成的前置判定放在预算之后、Key/端点过滤之前：预算 429 仍然优先，
  // 失败目标不会先被解析成 503/404。
  if (typeof ctx.preflightCandidates === 'function') {
    (ctx.preflightCandidates as () => unknown)();
  }

  ctx.list = resolveNonChatList(ctx);
  for (const [index, candidate] of ctx.list.entries()) {
    const outcome = await attemptNonChatResource(ctx, candidate, index + 1);
    if (outcome) return outcome;
    if (ctx.stopAll) break;
  }
  return finalNonChatError(ctx);
}

export { NONCHAT_ENTRIES };
