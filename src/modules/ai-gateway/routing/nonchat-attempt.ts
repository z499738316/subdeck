import { HttpError } from '../../../infra/errors.js';
import { normalizeAiAuthMode } from '../../../shared/ai/protocol/index.js';
import { activeAbortTracker, markCandidateSelected } from '../abort-tracker.js';
import { markAttributionAttemptFailed, skipAttributionCandidate } from '../attribution-tracker.js';
import { UPSTREAM_TIMEOUT_MS } from '../constants.js';
import { AiUpstreamError } from '../errors.js';
import {
  fetchAiUpstreamRaw,
  releaseUpstreamDeadline,
  sanitizeUpstreamError,
  upstreamRedactValues,
} from '../http.js';
import { findEndpointByTypes } from './candidates.js';
import { aiWithRowOverrides, matchedMappingOf } from '../../../shared/ai/models.js';
import type { AiEndpointConfig, AiModelResource, AiModelRow } from '../../../types/ai.js';

/** 候选资源视图：lookupResource 注入的资源对象里本文件读取的字段。 */
interface CandidateResource {
  id?: unknown;
  name?: unknown;
  enabled?: unknown;
  ai?: AiModelResource | null;
}

/** 目标视图：字段来自候选选择结果。 */
interface CandidateTarget {
  resourceId?: unknown;
  model?: unknown;
  type?: unknown;
  mapping?: unknown;
  priority?: unknown;
  weight?: unknown;
}

/**
 * 访问日志与归因的「实际模型」：命中目标的对外名（方案 B）；
 * 目标缺失时回退行命中名（测试构造候选的防御路径，生产路由恒有 target）。
 */
function servedModelOf(
  candidate: { row: AiModelRow; target?: CandidateTarget | null },
  clientModel: unknown,
) {
  const mapping = String(candidate.target?.mapping ?? '').trim();
  return mapping || matchedMappingOf(candidate.row, clientModel);
}

/** 非对话候选（含被选中的端点与密钥列表）。 */
interface NonChatCandidate {
  resource: CandidateResource;
  row: AiModelRow;
  target?: CandidateTarget | null;
  mode: string;
  endpoint?: AiEndpointConfig;
  keyInfo?: { useMultiKey: boolean; keyEntries: KeyEntry[] };
}

/** 上游密钥条目：明文 key 只在请求作用域内转发。 */
interface KeyEntry {
  id?: unknown;
  name?: unknown;
  key?: string;
  mask?: unknown;
  key_prefix?: unknown;
}

/** 冷却状态 seam（由网关 runtime.state/默认实例注入）。 */
interface StateView {
  clearCooldown(resourceId: unknown): unknown;
  markCooldown(resourceId: unknown, status: number): unknown;
}

/** 网关 runtime 注入 seam：只声明非对话路由实际调用的成员。 */
interface GatewayRuntimeView {
  fetchImpl?: unknown;
  selectUpstreamKeys(resource: unknown): KeyEntry[];
  markUpstreamKeyFailure(resourceId: unknown, keyEntry: KeyEntry, status: unknown): unknown;
  markUpstreamKeySuccess(resourceId: unknown, keyEntry: KeyEntry): unknown;
  state: StateView;
}

/** prepareUpstreamRequest 返回的适配请求视图（TTS 五 provider 单副本）。 */
interface PreparedRequest {
  body?: unknown;
  contentType?: unknown;
  endpointPath?: string;
  headers?: Record<string, unknown> | null;
  authorization?: unknown;
  authFailureHint?: string;
  badGatewayStatuses?: unknown;
  statusMap?: Record<string, unknown> | null;
}

/** 上游音频/二进制结果视图（providers/tts/collect 注入）。 */
interface NonChatResultAudio {
  kind?: unknown;
  audio?: unknown;
  bytes?: unknown;
  contentType?: string;
  characters?: unknown;
  [key: string]: unknown;
}

/** 非对话路由上下文：由 routing/nonchat 构造并注入。 */
interface NonChatAttemptContext {
  model?: unknown;
  acceptedEndpointTypes: ReadonlyArray<unknown>;
  prepareRawBody?: unknown;
  rawBody?: unknown;
  body?: unknown;
  contentType?: string;
  clientHeaders?: Record<string, string | string[] | undefined>;
  signal?: AbortSignal | null;
  timeoutMs?: number;
  maxResponseBytes?: number;
  endpointPath?: string;
  method?: string;
  runtime: GatewayRuntimeView;
  onUpstream?: unknown;
  validateResource?: unknown;
  processUpstreamResponse?: unknown;
  prepareUpstreamRequest?: unknown;
  attemptedUpstream: boolean;
  lastError: unknown;
  stopAll: boolean;
}

/** attemptNonChatResource 的成功结果：字段与 handlers 的 NonChatOutcome seam 兼容。 */
interface NonChatAttemptResult {
  response: Response;
  resource: {
    id: number;
    ai?: AiModelResource | null;
    [key: string]: unknown;
  };
  apiKey: string | undefined;
  endpoint: AiEndpointConfig;
  row: AiModelRow;
  target: CandidateTarget | null | undefined;
  mode: string;
  upstreamBody: unknown;
  model: string;
  upstreamModel: string;
  result: NonChatResultAudio;
}

/** 单目标密钥列表结果。 */
interface ResourceKeys {
  useMultiKey: boolean;
  keyEntries: KeyEntry[];
}

function resourceKeyEntries(
  resource: CandidateResource,
  runtime: GatewayRuntimeView,
): ResourceKeys {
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
function resolveNonChatBody(
  ctx: NonChatAttemptContext,
  resource: CandidateResource,
  row: AiModelRow,
) {
  const upstreamModel = row?.model || '';
  const prepareRaw = ctx.prepareRawBody as ((...args: unknown[]) => unknown) | null | undefined;
  const resolvedRawBody =
    typeof prepareRaw === 'function' ? prepareRaw(resource, row) : ctx.rawBody;
  const body = ctx.body;
  const upstreamBody =
    resolvedRawBody != null
      ? resolvedRawBody
      : body && typeof body === 'object'
        ? JSON.stringify({ ...(body as Record<string, unknown>), model: upstreamModel })
        : body;
  return { resolvedRawBody, upstreamBody };
}

function resolveNonChatAttemptRequest(
  ctx: NonChatAttemptContext,
  resource: CandidateResource,
  row: AiModelRow,
  endpoint: AiEndpointConfig,
  apiKey: string | undefined,
  payload: { upstreamBody: unknown; resolvedRawBody: unknown },
) {
  // 火山 TTS 需要按端点重建请求体与鉴权头（X-Api-Key，无 Authorization）；
  // 其他入口保持原有透传逻辑。ai 取命中条目的有效视图（上游名/typeConfig）。
  const ai = aiWithRowOverrides(resource.ai, row);
  const prepare = ctx.prepareUpstreamRequest as
    ((...args: unknown[]) => PreparedRequest | null) | null | undefined;
  const prepared =
    typeof prepare === 'function' ? prepare({ resource, endpoint, ai, apiKey, row }) : null;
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

function remainingAttemptMs(attemptStartedAt: number, attemptTimeoutMs: number) {
  return Math.max(1, attemptTimeoutMs - (Date.now() - attemptStartedAt));
}

function nonChatKeyInfo(keyEntry: KeyEntry | null, ordinal: number) {
  if (!keyEntry) return null;
  if (keyEntry.id === 'none') return { id: 0, name: '', ordinal: 0, prefix: '' };
  return {
    id: Number(keyEntry.id),
    name: String(keyEntry.name || ''),
    ordinal,
    prefix: String(keyEntry.mask || keyEntry.key_prefix || ''),
  };
}

function nonChatFetchArguments(
  ctx: NonChatAttemptContext,
  resource: CandidateResource,
  endpoint: AiEndpointConfig,
  keyEntry: KeyEntry,
  {
    prepared,
    requestBody,
    requestContentType,
    attemptStartedAt,
    attemptTimeoutMs,
    keyOrdinal,
  }: {
    prepared: PreparedRequest | null;
    requestBody: unknown;
    requestContentType: unknown;
    attemptStartedAt: number;
    attemptTimeoutMs: number;
    keyOrdinal: number;
  },
) {
  return {
    ai: resource.ai as AiModelResource,
    apiKey: keyEntry.key,
    body: requestBody,
    contentType: requestContentType as string,
    clientHeaders: ctx.clientHeaders,
    signal: ctx.signal,
    timeoutMs: remainingAttemptMs(attemptStartedAt, attemptTimeoutMs),
    maxResponseBytes: ctx.maxResponseBytes,
    // 适配器可覆盖路径（Azure 的 deployment / api-version 必须拼在 URL 上）。
    endpointPath: (prepared?.endpointPath || ctx.endpointPath || endpoint.path) as string,
    method: ctx.method || endpoint.method || 'POST',
    headers: (prepared?.headers || null) as Record<string, unknown> | null,
    authorization: prepared ? prepared.authorization !== false : true,
    authFailureHint: prepared?.authFailureHint || '',
    badGatewayStatuses: prepared?.badGatewayStatuses || null,
    statusMap: prepared?.statusMap || null,
    keyInfo: nonChatKeyInfo(keyEntry, keyOrdinal),
    fetchImpl: ctx.runtime.fetchImpl as Parameters<typeof fetchAiUpstreamRaw>[0]['fetchImpl'],
  };
}

function reportNonChatAttemptSuccess(
  ctx: NonChatAttemptContext,
  candidate: NonChatCandidate,
  endpoint: AiEndpointConfig,
  keyInfo: { useMultiKey: boolean },
  keyEntry: KeyEntry,
) {
  const { resource, row, target, mode } = candidate;
  ctx.runtime.state.clearCooldown(resource.id);
  if (keyInfo.useMultiKey) ctx.runtime.markUpstreamKeySuccess(resource.id, keyEntry);
  if (typeof ctx.onUpstream === 'function') {
    try {
      const notify = ctx.onUpstream as (payload: Record<string, unknown>) => unknown;
      notify({
        resource,
        row,
        model: servedModelOf(candidate, ctx.model),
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

async function processNonChatResponse(
  ctx: NonChatAttemptContext,
  response: Response,
  context: {
    resource: CandidateResource;
    row: AiModelRow;
    aiEndpoint: AiEndpointConfig;
    apiKey: string | undefined;
    attemptStartedAt: number;
    attemptTimeoutMs: number;
  },
) {
  const process = ctx.processUpstreamResponse as
    ((...args: unknown[]) => unknown) | null | undefined;
  if (typeof process !== 'function') return undefined;
  const { resource, row, aiEndpoint, apiKey, attemptStartedAt, attemptTimeoutMs } = context;
  releaseUpstreamDeadline(response);
  try {
    return await process({
      response,
      resource,
      endpoint: aiEndpoint,
      ai: aiWithRowOverrides(resource.ai, row),
      row,
      apiKey,
      signal: ctx.signal,
      // 响应体读取与上游请求共用同一个总超时，避免只限制响应头。
      timeoutMs: remainingAttemptMs(attemptStartedAt, attemptTimeoutMs),
    });
  } catch (err) {
    await response.body?.cancel().catch(() => {});
    throw err;
  }
}

async function performNonChatAttempt(
  ctx: NonChatAttemptContext,
  candidate: NonChatCandidate,
  keyEntry: KeyEntry,
  payload: { upstreamBody: unknown; resolvedRawBody: unknown },
  keyOrdinal: number,
) {
  const { resource, row, endpoint, keyInfo } = candidate;
  const aiEndpoint = endpoint as AiEndpointConfig;
  const apiKey = keyEntry.key;
  ctx.attemptedUpstream = true;
  const attemptStartedAt = Date.now();
  const attemptTimeoutMs = ctx.timeoutMs || UPSTREAM_TIMEOUT_MS;
  const request = resolveNonChatAttemptRequest(ctx, resource, row, aiEndpoint, apiKey, payload);
  const response = await fetchAiUpstreamRaw(
    nonChatFetchArguments(ctx, resource, aiEndpoint, keyEntry, {
      ...request,
      attemptStartedAt,
      attemptTimeoutMs,
      keyOrdinal,
    }),
  );
  const result = await processNonChatResponse(ctx, response, {
    resource,
    row,
    aiEndpoint,
    apiKey,
    attemptStartedAt,
    attemptTimeoutMs,
  });
  reportNonChatAttemptSuccess(
    ctx,
    candidate,
    aiEndpoint,
    keyInfo as { useMultiKey: boolean },
    keyEntry,
  );
  return {
    response,
    resource: resource as NonChatAttemptResult['resource'],
    apiKey,
    endpoint: aiEndpoint,
    row,
    target: candidate.target,
    mode: candidate.mode,
    upstreamBody: payload.upstreamBody,
    model: servedModelOf(candidate, ctx.model),
    upstreamModel: row?.model || '',
    result: result as NonChatResultAudio,
  };
}

async function runNonChatKeyAttempts(
  ctx: NonChatAttemptContext,
  target: NonChatCandidate,
  payload: { upstreamBody: unknown; resolvedRawBody: unknown },
) {
  const { resource, keyInfo } = target;
  const keys = keyInfo as { useMultiKey: boolean; keyEntries: KeyEntry[] };
  let modelFailed = false;
  for (const [keyIndex, keyEntry] of keys.keyEntries.entries()) {
    try {
      const outcome = await performNonChatAttempt(ctx, target, keyEntry, payload, keyIndex + 1);
      return { outcome, modelFailed: false };
    } catch (err) {
      markAttributionAttemptFailed(err, { aborted: Boolean(ctx.signal?.aborted) });
      if (ctx.signal?.aborted) throw err;
      modelFailed = true;
      if (err instanceof HttpError) {
        ctx.lastError = new AiUpstreamError(
          sanitizeUpstreamError(err.message, [], upstreamRedactValues(resource.ai)),
          {
            status: 502,
            retryable: true,
            errorExtra: (err.extra as { error?: unknown } | null | undefined)?.error || null,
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
        if (keys.useMultiKey) {
          ctx.runtime.markUpstreamKeyFailure(resource.id, keyEntry, err.upstreamStatus);
        }
        continue;
      }
      ctx.lastError = err;
      if (keys.useMultiKey) ctx.runtime.markUpstreamKeyFailure(resource.id, keyEntry, 0);
    }
  }
  return { outcome: null, modelFailed };
}

function prepareNonChatAttempt(
  context: NonChatAttemptContext,
  candidate: NonChatCandidate,
  candidateIndex: number,
) {
  const { resource, row } = candidate;
  const endpoint = findEndpointByTypes(resource.ai, context.acceptedEndpointTypes, row);
  if (!endpoint) {
    skipAttributionCandidate(candidateIndex, 'no_endpoint');
    return null;
  }
  const validate = context.validateResource as ((...args: unknown[]) => unknown) | null | undefined;
  if (typeof validate === 'function') {
    try {
      validate(resource, row);
    } catch (err) {
      skipAttributionCandidate(candidateIndex, 'invalid_config');
      throw err;
    }
  }
  let keyInfo: ResourceKeys;
  try {
    keyInfo = resourceKeyEntries(resource, context.runtime);
  } catch (err) {
    skipAttributionCandidate(candidateIndex, 'no_key');
    context.lastError = err;
    return null;
  }
  return { endpoint, keyInfo };
}

export async function attemptNonChatResource(
  ctx: unknown,
  candidate: NonChatCandidate,
  candidateIndex = 1,
) {
  // 边界：注入的非对话上下文（由 routing/nonchat 构造，字段与 base 一致）。
  const context = ctx as NonChatAttemptContext;
  if (context.signal?.aborted) {
    skipAttributionCandidate(candidateIndex, 'client_abort');
    throw new HttpError(499, '客户端已断开');
  }
  const { resource, row } = candidate;
  const prepared = prepareNonChatAttempt(context, candidate, candidateIndex);
  if (!prepared) return null;
  const { endpoint, keyInfo } = prepared;
  // 候选即将发请求：先补 model/资源/目标归属，失败/断开的 499 行也能定位上游。
  markCandidateSelected(activeAbortTracker(), {
    candidateIndex,
    model: servedModelOf(candidate, context.model),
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
  const payload = resolveNonChatBody(context, resource, row);
  const target: NonChatCandidate = { ...candidate, endpoint, keyInfo };
  const { outcome, modelFailed } = await runNonChatKeyAttempts(context, target, payload);
  if (outcome) return outcome;
  if (context.stopAll) return null;
  if (modelFailed) {
    const status =
      context.lastError instanceof AiUpstreamError ? context.lastError.upstreamStatus : 0;
    context.runtime.state.markCooldown(resource.id, status);
  }
  return null;
}
