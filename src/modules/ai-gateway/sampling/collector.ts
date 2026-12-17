/*
 * 采样收集器（4.11.0）：从网关生命周期只取原始类型快照，响应结束后异步写入。
 * 明确禁止接收 gw/req/res/body/usage/upstreamInfo/aggregate/accessKey 等对象；
 * 对外方法只接收计数、布尔、枚举与名称字符串，并在入口立即落地为快照。
 * 所有监听器与写入都 try/catch；失败只丢样本，不改变响应/SSE/访问日志/用量。
 */
import { moduleLogger } from '../../../infra/logger.js';
import { buildSampleRecord, errorCategoryOf, responseTypeOf, truncateCodeUnits } from './record.js';

const logger = moduleLogger('ai-sampling');
const TOKEN_FIELDS: ReadonlyArray<
  'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'
> = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'];
// 入口即按上限截断 model（S-02）：请求体可达 32MB，不能把原始串保留到 finalize
// 再做码点处理；512 个 UTF-16 单元足够覆盖落库上限（120 码点）。
const MODEL_MAX_UNITS = 512;

/** 请求体读取视图：入口只读取计数/布尔/名称来源，正文内容不落地。 */
interface RequestBodyView {
  messages?: unknown;
  input?: unknown;
  system?: unknown;
  instructions?: unknown;
  tools?: unknown;
  functions?: unknown;
  stream?: unknown;
  max_tokens?: unknown;
  max_output_tokens?: unknown;
  model?: unknown;
}

/** 上游 usage 快照读取视图：字段保持 unknown，由 applyUsage 逐项转换。 */
interface UsageInput {
  model?: unknown;
  upstreamModel?: unknown;
  inputTokens?: unknown;
  outputTokens?: unknown;
  detail?: UsageDetailSource | null;
  isStream?: unknown;
  firstByteMs?: unknown;
  stopReason?: unknown;
}

interface UsageDetailSource {
  cache?: CacheSource | null;
  stream_error?: unknown;
  no_usage_from_upstream?: unknown;
}

interface CacheSource {
  read_tokens?: unknown;
  creation_tokens?: unknown;
}

/** 采样字段读取视图：只允许资源标识。 */
interface SampleFieldsView {
  resourceId?: unknown;
  resourceName?: unknown;
}

/** tracker 注入 seam：只调用 snapshot 并读取原始快照字段。 */
interface TrackerView {
  snapshot?: (input: { clientStarted: boolean; isStream: boolean }) => unknown;
}

interface TrackerSnapshotView {
  upstreamStatus?: unknown;
  attempts?: unknown;
  candidateIndex?: unknown;
  firstByteMs?: unknown;
  stage?: unknown;
}

/** 响应事件对象视图：只读取状态与注册事件监听。 */
interface ResponseView {
  headersSent?: unknown;
  statusCode?: unknown;
  getHeader?: (name: string) => unknown;
  setHeader?: (...args: unknown[]) => unknown;
  writeHead?: (...args: unknown[]) => unknown;
  once(event: string, listener: () => void): unknown;
}

/** finalize 后写入 sink 的原始快照。 */
interface BodySummary {
  messageCount: number;
  hasSystem: boolean;
  toolCount: number;
  maxTokens: number;
}

interface UsageState {
  model: string;
  upstreamModel: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  isStream: boolean;
  firstByteMs: number;
  streamError: boolean;
  noUsageFromUpstream: boolean;
  stopReason: string;
}

interface SampleState {
  requestId: unknown;
  aggregateId: unknown;
  aggregateName: unknown;
  endpointType: string;
  protocol: string;
  resourceId: number;
  resourceName: string;
  clientModel: string;
  upstreamModel: string;
  isStream: boolean;
  bodySummary: BodySummary | null;
  usage: UsageState | null;
  responseContentType: string;
  finalized: boolean;
  scheduled: boolean;
}

/** 落库行形状：与 record.buildSampleRecord 返回的 32 列一致。 */
interface SamplingRecordRow {
  createdAt: string;
  [column: string]: string | number;
}

/** 写入上限 seam：由采样服务每次请求提供 now。 */
interface SamplingLimits {
  maxPerHour: number;
  maxTotal: number;
  now?: number;
}

interface SampleCollectorOptions {
  requestId?: unknown;
  aggregateId?: unknown;
  aggregateName?: unknown;
  endpointType?: string;
  protocol?: string;
  tracker?: unknown;
  sink?: unknown;
  limits?: SamplingLimits;
  clock?: () => number;
  hrtime?: () => bigint;
}

interface BuildRecordContext {
  res: unknown;
  aborted: boolean;
  tracker: unknown;
  startedAt: bigint;
  hrtime: () => bigint;
  clock: () => number;
}

type SamplingSink = (record: SamplingRecordRow, limits: SamplingLimits) => unknown;
type FinalizeFn = (res: unknown, aborted: boolean) => void;

interface ThenableLike {
  then?: unknown;
  catch: (onRejected: (reason: unknown) => void) => unknown;
}

/** 异常对象边界：只读取 name/code，不展开 message/stack。 */
function errorMeta(err: unknown): { name?: unknown; code?: unknown } {
  return err && typeof err === 'object' ? (err as { name?: unknown; code?: unknown }) : {};
}

function logFailure(requestId: unknown, err: unknown) {
  try {
    const meta = errorMeta(err);
    // 只记录 request_id 与失败原因 name/code；不记录任何采样字段值。
    logger.warn('AI 采样写入失败，样本丢弃', {
      requestId: String(requestId || '').slice(0, 64),
      name: meta.name,
      code: meta.code,
    });
  } catch {
    /* 日志失败不影响请求 */
  }
}

function tokensOf(detail: UsageDetailSource | null | undefined) {
  const rawCache = detail?.cache;
  const cache: CacheSource = rawCache && typeof rawCache === 'object' ? rawCache : {};
  return {
    cacheReadTokens: Math.max(0, Number(cache.read_tokens) || 0),
    cacheWriteTokens: Math.max(0, Number(cache.creation_tokens) || 0),
  };
}

function applyRequestBody(state: SampleState, body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return;
  // 边界：请求体 JSON 对象；只读取摘要/模型来源，正文与工具内容不复制。
  const view = body as RequestBodyView;
  const messages = Array.isArray(view.messages)
    ? view.messages
    : Array.isArray(view.input)
      ? view.input
      : [];
  const tools = Array.isArray(view.tools)
    ? view.tools
    : Array.isArray(view.functions)
      ? view.functions
      : [];
  state.isStream = view.stream === true;
  state.bodySummary = {
    messageCount: Math.min(100_000, messages.length),
    hasSystem:
      (typeof view.system === 'string' && view.system.length > 0) ||
      (Array.isArray(view.system) && view.system.length > 0) ||
      (typeof view.instructions === 'string' && view.instructions.length > 0),
    toolCount: Math.min(10_000, tools.length),
    maxTokens: Math.min(
      1_000_000_000_000,
      Math.max(0, Math.round(Number(view.max_tokens ?? view.max_output_tokens) || 0)),
    ),
  };
  state.clientModel =
    typeof view.model === 'string' ? truncateCodeUnits(view.model, MODEL_MAX_UNITS) : '';
}

function applyUsage(state: SampleState, usage: unknown) {
  if (!usage || typeof usage !== 'object') return;
  // 边界：上游 usage 快照对象；字段保持 unknown，逐项转换/守卫。
  const view = usage as UsageInput;
  state.usage = {
    model: typeof view.model === 'string' ? truncateCodeUnits(view.model, MODEL_MAX_UNITS) : '',
    upstreamModel:
      typeof view.upstreamModel === 'string'
        ? truncateCodeUnits(view.upstreamModel, MODEL_MAX_UNITS)
        : '',
    inputTokens: Math.max(0, Number(view.inputTokens) || 0),
    outputTokens: Math.max(0, Number(view.outputTokens) || 0),
    ...tokensOf(view.detail),
    isStream: Boolean(view.isStream),
    firstByteMs: Math.max(0, Number(view.firstByteMs) || 0),
    streamError: view.detail?.stream_error === true,
    noUsageFromUpstream: view.detail?.no_usage_from_upstream === true,
    stopReason: typeof view.stopReason === 'string' ? view.stopReason : '',
  };
}

function usageSourceOf(usage: UsageState | null) {
  if (usage?.noUsageFromUpstream) return 'estimated';
  return TOKEN_FIELDS.some((field) => Number(usage?.[field]) > 0) ? 'upstream' : '';
}

/** 边界：Node 响应事件对象；空值/缺方法仍由调用处 try 兜住并记日志。 */
function responseViewOf(res: unknown): ResponseView {
  return res as ResponseView;
}

/** 边界：注入的 tracker seam；先做对象/函数守卫再读取 snapshot。 */
function trackerViewOf(tracker: unknown): TrackerView | null {
  return tracker && (typeof tracker === 'object' || typeof tracker === 'function')
    ? (tracker as TrackerView)
    : null;
}

/** 边界：tracker.snapshot 返回的原始快照；非对象/函数回落空视图，保持原 `|| {}` 语义。 */
function trackerSnapshotOf(value: unknown): TrackerSnapshotView {
  return value && (typeof value === 'object' || typeof value === 'function')
    ? (value as TrackerSnapshotView)
    : {};
}

/** 边界：sink 返回值可能是 thenable；先做对象/函数守卫再读取 then/catch。 */
function thenableOf(value: unknown): ThenableLike | null {
  return value && (typeof value === 'object' || typeof value === 'function')
    ? (value as ThenableLike)
    : null;
}

function snapshotOf(
  tracker: unknown,
  response: ResponseView,
  isStream: boolean,
): TrackerSnapshotView {
  return trackerSnapshotOf(
    trackerViewOf(tracker)?.snapshot?.({ clientStarted: Boolean(response?.headersSent), isStream }),
  );
}

function outcomeFieldsOf(
  usage: UsageState | null,
  response: ResponseView,
  snapshot: TrackerSnapshotView,
  aborted: boolean,
) {
  const clientStatus = aborted ? 499 : Number(response?.statusCode) || 0;
  const upstreamStatus = Number(snapshot.upstreamStatus) || 0;
  const attempts = Number(snapshot.attempts) || 0;
  return {
    clientStatus,
    upstreamStatus,
    attempts,
    candidateIndex: Number(snapshot.candidateIndex) || 0,
    errorCategory: errorCategoryOf({
      aborted,
      streamError: Boolean(usage?.streamError),
      clientStatus,
      upstreamStatus,
      attempts,
    }),
    upstreamErrorStatus: clientStatus >= 400 && upstreamStatus >= 400 ? upstreamStatus : 0,
    abortStage: aborted ? String(snapshot.stage || 'unknown') : '',
  };
}

function usageFieldsOf(
  usage: UsageState | null,
  snapshot: TrackerSnapshotView,
  hrtime: () => bigint,
  startedAt: bigint,
) {
  return {
    firstByteMs: Math.max(0, Number(usage?.firstByteMs) || 0, Number(snapshot.firstByteMs) || 0),
    durationMs: Math.round(Number(hrtime() - startedAt) / 1e6),
    inputTokens: usage?.inputTokens || 0,
    outputTokens: usage?.outputTokens || 0,
    cacheReadTokens: usage?.cacheReadTokens || 0,
    cacheWriteTokens: usage?.cacheWriteTokens || 0,
    stopReason: usage?.stopReason || '',
    streamError: Boolean(usage?.streamError),
  };
}

function summaryFieldsOf(summary: Partial<BodySummary>) {
  return {
    messageCount: summary.messageCount || 0,
    hasSystem: Boolean(summary.hasSystem),
    toolCount: summary.toolCount || 0,
    maxTokens: summary.maxTokens || 0,
  };
}

function responseContentTypeOf(state: SampleState, response: ResponseView) {
  if (state.responseContentType) return state.responseContentType;
  try {
    const header = response.getHeader?.('content-type');
    return typeof header === 'string' ? header : '';
  } catch {
    return '';
  }
}

function buildRecord(
  state: SampleState,
  { res, aborted, tracker, startedAt, hrtime, clock }: BuildRecordContext,
): SamplingRecordRow {
  const usage = state.usage;
  const response = responseViewOf(res);
  const isStream = Boolean(usage?.isStream || state.isStream);
  const snapshot = snapshotOf(tracker, response, isStream);
  const summary: Partial<BodySummary> = state.bodySummary || {};
  return buildSampleRecord({
    createdAt: new Date(clock()).toISOString(),
    requestId: state.requestId,
    aggregateId: state.aggregateId,
    aggregateName: state.aggregateName,
    resourceId: state.resourceId,
    resourceName: state.resourceName,
    clientModel: usage?.model || state.clientModel,
    upstreamModel: usage?.upstreamModel || '',
    protocol: state.protocol,
    endpointType: state.endpointType,
    isStream,
    responseType: responseTypeOf(response.headersSent, responseContentTypeOf(state, response)),
    usageSource: usageSourceOf(usage),
    ...outcomeFieldsOf(usage, response, snapshot, aborted),
    ...usageFieldsOf(usage, snapshot, hrtime, startedAt),
    ...summaryFieldsOf(summary),
  });
}

function applyFields(state: SampleState, fields: unknown) {
  if (!fields || typeof fields !== 'object') return;
  // 边界：网关上报的采样字段（只认资源标识）。
  const view = fields as SampleFieldsView;
  if (view.resourceId !== undefined) state.resourceId = Number(view.resourceId) || 0;
  if (view.resourceName !== undefined) state.resourceName = String(view.resourceName || '');
}

function captureAssignedHeader(state: SampleState, name: unknown, value: unknown) {
  if (String(name ?? '').toLowerCase() !== 'content-type') return;
  if (typeof value === 'string') state.responseContentType = value;
  else if (Array.isArray(value) && typeof value[0] === 'string') {
    state.responseContentType = value[0];
  }
}

function captureWriteHeadHeaders(state: SampleState, headers: unknown) {
  if (!headers || typeof headers !== 'object') return;
  for (const [name, value] of Object.entries(headers as Record<string, unknown>)) {
    captureAssignedHeader(state, name, value);
  }
}

function wrapResponseHeaders(response: ResponseView, state: SampleState) {
  const originalWriteHead = response.writeHead;
  if (typeof originalWriteHead === 'function') {
    response.writeHead = function wrappedWriteHead(this: unknown, ...args: unknown[]) {
      captureWriteHeadHeaders(state, args[1]);
      return originalWriteHead.apply(this, args);
    };
  }
  const originalSetHeader = response.setHeader;
  if (typeof originalSetHeader === 'function') {
    response.setHeader = function wrappedSetHeader(this: unknown, ...args: unknown[]) {
      captureAssignedHeader(state, args[0], args[1]);
      return originalSetHeader.apply(this, args);
    };
  }
}

function attachToResponse(state: SampleState, res: unknown, finalize: FinalizeFn) {
  try {
    const response = responseViewOf(res);
    wrapResponseHeaders(response, state);
    // 响应事件可能早于 handler 的 usage 上报（Fastify inject 下 finish 同步触发）；
    // 统一推迟到当前栈结束后的 setImmediate，既保证写入发生在响应结束之后，
    // 也让 usage 快照先落定。只调度一次，重复 finish/close 不重复写。
    const schedule = (aborted: boolean) => {
      if (state.scheduled) return;
      state.scheduled = true;
      setImmediate(() => finalize(res, aborted));
    };
    response.once('finish', () => schedule(false));
    response.once('close', () => schedule(true));
  } catch (err) {
    logFailure(state.requestId, err);
  }
}

function collectorApi(state: SampleState, finalize: FinalizeFn) {
  return {
    attach(res: unknown) {
      attachToResponse(state, res, finalize);
    },
    setRequestBody(body: unknown) {
      try {
        applyRequestBody(state, body);
      } catch {
        /* 摘要失败不影响请求 */
      }
    },
    setSampleFields(fields: unknown) {
      try {
        applyFields(state, fields);
      } catch {
        /* 观测失败不影响请求 */
      }
    },
    setUsage(usage: unknown) {
      try {
        applyUsage(state, usage);
      } catch {
        /* 观测失败不影响请求 */
      }
    },
    finalize,
  };
}

export function createSampleCollector({
  requestId = '',
  aggregateId = 0,
  aggregateName = '',
  endpointType = '',
  protocol = '',
  tracker = null,
  sink,
  limits,
  clock = Date.now,
  hrtime = () => process.hrtime.bigint(),
}: SampleCollectorOptions = {}) {
  const startedAt = hrtime();
  const state: SampleState = {
    requestId,
    aggregateId,
    aggregateName,
    endpointType,
    protocol,
    resourceId: 0,
    resourceName: '',
    clientModel: '',
    upstreamModel: '',
    isStream: false,
    bodySummary: null,
    usage: null,
    responseContentType: '',
    finalized: false,
    scheduled: false,
  };

  function finalize(res: unknown, aborted: boolean) {
    if (state.finalized) return;
    state.finalized = true;
    const ctx: BuildRecordContext = { res, aborted, tracker, startedAt, hrtime, clock };
    try {
      const record = buildRecord(state, ctx);
      // 边界：sink/limits 为注入 seam；缺省时保留原 TypeError→logFailure 路径。
      const result = (sink as SamplingSink)(record, limits as SamplingLimits);
      const pending = thenableOf(result);
      if (pending && typeof pending.then === 'function') {
        pending.catch((err: unknown) => logFailure(state.requestId, err));
      }
    } catch (err) {
      logFailure(state.requestId, err);
    }
  }

  return collectorApi(state, finalize);
}
