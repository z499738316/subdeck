/*
 * 公开网关的访问日志上下文与用量落库。
 *
 * 行为基线是 server.js 中 `/cc` 内联实现（1.34.1）：日志字段、detail 键名、
 * 失败通知的一次性语义与脱敏口径都逐字保留。setAccessContext 由调用方注入，
 * 避免模块反向 import server.js；recordAiUsage / recordAiGatewayFailure 属于
 * 同模块依赖，直接 import，不重复注入。
 */
import { HttpError } from '../../../infra/errors.js';
import { cleanUpstreamKeyName } from '../../../infra/access-log-detail.js';
import { AiUpstreamError } from '../errors.js';
import { markAttributionError } from '../attribution-tracker.js';
import { MAX_BILLING_COST } from '../../../shared/ai/pricing/cost.js';
import { hasForbiddenTierChar } from '../../../shared/ai/pricing/parser.js';
import { errText, moduleLogger } from '../../../infra/logger.js';

// 通知接入失败只记聚合 id/requestId 与去 URL、截断的错误摘要；logger 可注入（测试用）。
const LOG_MODULE = 'ai-gateway';
const gatewayLogger = moduleLogger(LOG_MODULE);

/** 访问日志上下文注入 seam：调用方保证传入函数（与既有运行期一致）。 */
type AccessContextSink = (res: unknown, patch: Record<string, unknown>) => unknown;

/** 资源归属视图：字段来自上游候选对象，只读取既有键。 */
interface UpstreamResourceView {
  id?: unknown;
  name?: unknown;
  slug?: unknown;
}

/** 上游上下文输入：onUpstream/候选共用；字段均为宽松读取。 */
interface UpstreamContextInput {
  model?: unknown;
  resource?: UpstreamResourceView | null;
  protocol?: unknown;
  targetType?: unknown;
  mode?: unknown;
  priority?: unknown;
  weight?: unknown;
  endpointType?: unknown;
  includeEndpointType?: unknown;
  upstreamModel?: unknown;
}

/** usage 视图：网关 onUsage 载荷；detail 只读取既有键。 */
interface GatewayUsageView {
  model?: unknown;
  upstreamModel?: unknown;
  inputTokens?: unknown;
  outputTokens?: unknown;
  isStream?: unknown;
  firstByteMs?: unknown;
  detail?: unknown;
}

/** 访问日志 detail 的读取视图（只读取既有键，不展开正文/头/密钥）。 */
interface GatewayUsageDetail {
  cache?: { read_tokens?: unknown; creation_tokens?: unknown } | null;
  units?: unknown;
  usage_estimated?: unknown;
  cost_unknown?: unknown;
  request_id?: unknown;
  stream_error?: unknown;
  no_usage_from_upstream?: unknown;
  [key: string]: unknown;
}

/** 费用结果视图：由 recordUsage（计数模块）返回。 */
interface CostInfoView {
  billable?: unknown;
  costUnknown?: unknown;
  mode?: unknown;
  cost?: unknown;
  tier?: unknown;
}

/** recordUsage 注入 seam（计数模块的 recordAiUsage）。 */
type RecordUsageFn = (input: Record<string, unknown>) => unknown;

/** 失败通知注入 seam。 */
type NotifyFailureFn = (payload: Record<string, unknown>) => unknown;

/** 异常对象边界：只读取 name/code，不展开 message/stack。 */
function errorMeta(err: unknown): { name?: unknown; code?: unknown } {
  return err && typeof err === 'object' ? (err as { name?: unknown; code?: unknown }) : {};
}

/**
 * 网关失败请求的日志标注：detail.error 三件套（1.13.0）。
 * type 区分错误来源；code 是上游原始状态码（拿不到为 0）；status_code 是网关
 * 回给客户端的状态码。只记状态与分类，不记上游响应体或地址。
 */
export function recordGatewayError(res: unknown, err: unknown, setAccessContext: unknown) {
  const setContext = setAccessContext as AccessContextSink;
  const isUpstream = err instanceof AiUpstreamError;
  setContext(res, {
    detail: {
      error: {
        type: isUpstream
          ? 'upstream_error'
          : err instanceof HttpError
            ? 'http_error'
            : 'internal_error',
        code: isUpstream ? Number(err.upstreamStatus) || 0 : 0,
        // 边界：异常对象视图；非 HttpError 的 status 在 base 中同样是属性读取（缺失即 NaN→0）。
        status_code: Number((err as { status?: unknown }).status) || 0,
      },
    },
  });
  markAttributionError(err);
}

const COST_MODES: ReadonlySet<unknown> = new Set([
  'usage',
  'per_request',
  'per_unit',
  'expression',
]);
const COST_DETAIL_KEYS = new Set([
  'cost',
  'cost_mode',
  'cost_tier',
  'cost_unknown',
  'cost_unbilled',
]);

/*
 * applyAiUsage 只合并用量观测；五个费用键由 recordGatewayUsage 独家写入。
 * 这里先剥掉上游/入口可能带来的 cost_*（例如非对话入口的 cost_unknown），
 * 保证写失败或早退时行上天然没有状态键，统计按无键行（定格未知）计。
 */
function costFreeDetail(detail: unknown) {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return {};
  // 边界：访问日志 detail 对象；只按既有键复制，未识别键原样保留语义不变。
  const source = detail as Record<string, unknown>;
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (!COST_DETAIL_KEYS.has(key)) copy[key] = value;
  }
  return copy;
}

/** onUsage 回调：把 ai-gateway 采集的消耗指标写进访问日志上下文。 */
export function applyAiUsage(res: unknown, usage: unknown, setAccessContext: unknown) {
  // 边界：onUsage 载荷；base 直接读取 usage.model（null 会抛 TypeError），这里保持直接读取。
  const view = usage as GatewayUsageView;
  const setContext = setAccessContext as AccessContextSink;
  setContext(res, {
    model: view.model || '',
    upstreamModel: view.upstreamModel || '',
    inputTokens: view.inputTokens || 0,
    outputTokens: view.outputTokens || 0,
    isStream: Boolean(view.isStream),
    firstByteMs: view.firstByteMs || 0,
    detail: costFreeDetail(view.detail),
  });
}

/**
 * onUpstreamKey 回调：每次真正发出上游请求前记录本次密钥标识。只写 id 与
 * 清洗后的名称；auth=none 记 id=0 且不写名称。上游密钥内容、打码值、
 * key_cipher 与上游地址绝不进入上下文。
 */
export function recordGatewayUpstreamKey(res: unknown, key: unknown, setAccessContext: unknown) {
  const view = key as { id?: unknown; name?: unknown } | null | undefined;
  const setContext = setAccessContext as AccessContextSink;
  const id = view?.id === 'none' ? 0 : Number(view?.id);
  if (!Number.isSafeInteger(id) || id < 0) return;
  const name = id > 0 ? cleanUpstreamKeyName(view?.name) : '';
  setContext(res, {
    detail: { upstream_key_id: id, upstream_key_name: name || undefined },
  });
}

/**
 * onUpstream 回调：记录上游模型与资源归属。聚合网关的 target_name 是聚合名，
 * 上游资源名另存 detail（1.13.0）；resource_id/slug 是稳定归属键（1.13.2）。
 * messages 入口不写 endpoint_type，其余对话入口写 endpoint_type。
 */
export function setUpstreamContext(
  res: unknown,
  upstream: UpstreamContextInput,
  setAccessContext: unknown,
  includeEndpointType = true,
) {
  const detail: Record<string, unknown> = {
    model: upstream.model,
    modelName: upstream.resource?.name || '',
    upstream_resource: upstream.resource?.name || '',
    resource_id: upstream.resource?.id || null,
    resource_slug: upstream.resource?.slug || '',
    protocol: upstream.protocol,
  };
  if (upstream.targetType) detail.target_type = upstream.targetType;
  if (upstream.mode) detail.mode = upstream.mode;
  if (upstream.priority !== undefined && upstream.priority !== null) {
    detail.priority = upstream.priority;
  }
  if (upstream.weight !== undefined && upstream.weight !== null) detail.weight = upstream.weight;
  if (includeEndpointType) detail.endpoint_type = upstream.endpointType || '';
  const setContext = setAccessContext as AccessContextSink;
  setContext(res, { detail });
}

/** 合法金额：JSON 数字、有限、不小于 0、不超过单次上限（与统计侧同一判定）。 */
function isLegalCost(value: unknown) {
  return (
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_BILLING_COST
  );
}

/** cost_tier 写入前再收一道：trim 后非空、1–32 个码点、不含控制字符/引号/反斜杠。 */
function normalizeCostTier(value: unknown) {
  if (typeof value !== 'string') return undefined;
  const tier = value.trim();
  if (!tier || Array.from(tier).length > 32 || hasForbiddenTierChar(tier)) return undefined;
  return tier;
}

/** 只显式构造五个费用键；三态互斥，未计费优先于费用未知。 */
function buildCostDetail(costInfo: unknown) {
  if (!costInfo || typeof costInfo !== 'object') return null;
  // 边界：计数模块返回的费用结果；字段逐个 isLegalCost/COST_MODES 判定。
  const view = costInfo as CostInfoView;
  if (view.billable === false) return { cost_unbilled: true };
  if (view.costUnknown) return { cost_unknown: true };
  if (!COST_MODES.has(view.mode)) return { cost_unknown: true };
  if (!isLegalCost(view.cost)) return { cost_unknown: true };
  // 边界：COST_MODES 成员即枚举字符串；成员判定后按 string 写入。
  const mode = view.mode as string;
  const detail: Record<string, unknown> = { cost: view.cost, cost_mode: mode };
  if (mode === 'expression') {
    const tier = normalizeCostTier(view.tier);
    if (tier) detail.cost_tier = tier;
  }
  return detail;
}

/** recordGatewayUsage 的入参：来自网关分发器，字段可缺省。 */
interface RecordGatewayUsageInput {
  aggregate?: { id?: unknown } | null;
  upstreamInfo?: ({ resource?: { id?: unknown } | null } & Record<string, unknown>) | null;
  usage?: GatewayUsageView | null;
  path?: unknown;
  res?: unknown;
  setAccessContext?: unknown;
  recordUsage?: unknown;
  accessKeyId?: unknown;
  buildDetail?: (costInfo: unknown) => Record<string, unknown> | null;
}

function usageRecordInput(
  aggregate: { id?: unknown },
  upstreamInfo: { resource?: { id?: unknown } | null } & Record<string, unknown>,
  usage: GatewayUsageView | null | undefined,
  detail: GatewayUsageDetail,
  path: unknown,
  accessKeyId: unknown,
) {
  return {
    aggregate,
    resource: upstreamInfo.resource,
    usage: {
      inputTokens: usage?.inputTokens || 0,
      outputTokens: usage?.outputTokens || 0,
      cacheReadTokens: Number(detail.cache?.read_tokens) || 0,
      cacheWriteTokens: Number(detail.cache?.creation_tokens) || 0,
      units: detail.units && typeof detail.units === 'object' ? detail.units : {},
      estimated: Boolean(detail.usage_estimated),
      costUnknown: Boolean(detail.cost_unknown),
    },
    protocol: upstreamInfo.protocol,
    path,
    model: upstreamInfo.model || '',
    row: upstreamInfo.row || null,
    accessKeyId,
  };
}

export function recordGatewayUsage({
  aggregate,
  upstreamInfo,
  usage,
  path,
  res,
  setAccessContext,
  recordUsage,
  accessKeyId = null,
  buildDetail = buildCostDetail,
}: RecordGatewayUsageInput) {
  if (!aggregate?.id || !upstreamInfo?.resource?.id) return;
  const detailSource = usage?.detail;
  // 边界：usage.detail JSON 对象；只读取既有键，不展开正文/头/密钥。
  const detail: GatewayUsageDetail =
    detailSource && typeof detailSource === 'object' ? (detailSource as GatewayUsageDetail) : {};
  let costInfo: unknown = null;
  try {
    if (typeof recordUsage !== 'function') return;
    const record = recordUsage as RecordUsageFn;
    costInfo = record(usageRecordInput(aggregate, upstreamInfo, usage, detail, path, accessKeyId));
  } catch {
    /* 计数失败不影响响应；拿不到当次费用结果时不写费用键 */
  }
  // 构造与写入都不能把异常抛给响应路径（S-13）；失败时这一行不带任何费用键，
  // 计数表已累加完，保持不动。buildDetail 仅供测试注入，生产默认 buildCostDetail。
  try {
    const costDetail = buildDetail(costInfo);
    if (costDetail && typeof setAccessContext === 'function') {
      const setContext = setAccessContext as AccessContextSink;
      setContext(res, { detail: costDetail });
    }
  } catch (err) {
    // 只记固定文案与 id/name/code，不记 message、detail、usage 或上游信息。
    const meta = errorMeta(err);
    gatewayLogger.warn('AI 费用定格写入访问日志失败', {
      aggregateId: aggregate.id,
      resourceId: upstreamInfo.resource.id,
      requestId: typeof detail.request_id === 'string' ? detail.request_id : '',
      errorName: meta.name,
      errorCode: meta.code,
    });
  }
}

/**
 * AI 报错通知的失败字段：只保留来源枚举与数字状态码，绝不携带异常
 * message/detail、上游响应、URL 或请求内容。
 */
export function gatewayFailureFields(err: unknown) {
  if (err instanceof AiUpstreamError) {
    return {
      errorType: 'upstream',
      clientStatus: Number(err.status) || 0,
      upstreamStatus: Number(err.upstreamStatus) || 0,
    };
  }
  if (err instanceof HttpError) {
    return { errorType: 'http', clientStatus: Number(err.status) || 0, upstreamStatus: 0 };
  }
  return { errorType: 'internal', clientStatus: 500, upstreamStatus: 0 };
}

/** 失败上报器入参：字段由分发器注入，logger 可替换（测试用）。 */
interface FailureReporterOptions {
  aggregate?: { id?: unknown; name?: unknown } | null;
  body?: unknown;
  requestId?: unknown;
  res?: unknown;
  notifyFailure?: unknown;
  logger?: unknown;
}

/**
 * 每个 AI 网关请求一个 one-shot 失败上报器。抛错路径在错误响应写出后调用，
 * 流式中途 error 在 onUsage（响应已结束）里调用；一次客户端请求最多计 1 次，
 * 故障转移/重试不重复计数。所有异常在 recordAiGatewayFailure 内吸收。
 */
export function createAiGatewayFailureReporter({
  aggregate,
  body,
  requestId,
  res,
  notifyFailure,
  logger = gatewayLogger,
}: FailureReporterOptions) {
  let reported = false;
  const bodyView = body as { model?: unknown } | null | undefined;
  const resView = res as { writableEnded?: unknown; destroyed?: unknown } | null | undefined;
  const model = typeof bodyView?.model === 'string' ? bodyView.model.trim() : '';
  return (failure: unknown) => {
    const failureView = failure as { streamError?: unknown } | null | undefined;
    if (reported) return;
    // 客户端中途断开（访问日志记 499）不计入，避免把主动取消当成上游故障。
    if (failureView?.streamError && (!resView?.writableEnded || resView?.destroyed)) return;
    reported = true;
    if (typeof notifyFailure !== 'function') return;
    try {
      const notify = notifyFailure as NotifyFailureFn;
      // 边界：失败上报入参；base 直接读取 aggregate.id（null 会抛 TypeError 并被下方 catch 吸收）。
      const aggregateView = aggregate as { id?: unknown; name?: unknown };
      notify({
        aggregateId: aggregateView.id,
        aggregateName: aggregateView.name,
        model,
        requestId,
        ...(failure as Record<string, unknown>),
      });
    } catch (err) {
      moduleLogger(LOG_MODULE, logger).warn('AI 报错通知接入失败', {
        aggregateId: aggregate?.id,
        requestId,
        error: errText(err as { message?: unknown } | null | undefined),
      });
    }
  };
}

/** 请求体观测入参选项：stream 只在调用方明确传布尔值时写列。 */
interface RequestBodyOptions {
  stream?: unknown;
}

/**
 * 观测字段：客户端原始请求模型与是否携带 safeguards（1.13.0 协议审查 minor-3，
 * 修订版）。挂在入站 body 解析成功后、调 handler 前——reportUsage 只在成功终点
 * 触发，失败路径（throw / 中断 / handler 内 400 直接返回）会丢字段，而分类器
 * 观测恰恰需要失败路径覆盖；入站 context 随响应生命周期落库，三条路径全覆盖。
 * 都只进 detail 不落列：access_logs.model 存的是映射后模型，靠 client_model
 * 才能定位分类器回退流量。消毒：截断 120，空则不写键；safeguards 只记布尔、
 * 仅 true 时写键，内容（可能含工具描述/计划摘要）绝不落库。
 * stream 只在调用方明确传入布尔值时写 is_stream 列（客户端流式意图）；
 * 非对话入口与 count_tokens 不传，保持旧口径。
 */
export function recordGatewayRequestBody(
  res: unknown,
  body: unknown,
  setAccessContext: unknown,
  { stream }: RequestBodyOptions = {},
) {
  const view = body as { model?: unknown; safeguards?: unknown } | null | undefined;
  const clientModel = typeof view?.model === 'string' ? view.model.trim().slice(0, 120) : '';
  const detail: Record<string, unknown> = {};
  if (clientModel) detail.client_model = clientModel;
  if (view && typeof view === 'object' && view.safeguards != null) detail.has_safeguards = true;
  // 客户端流式意图在请求体解析后即落列：失败/断开的 499 行也能区分流式与否。
  const setContext = setAccessContext as AccessContextSink;
  setContext(res, typeof stream === 'boolean' ? { detail, isStream: stream } : { detail });
}

/**
 * 候选项选定即写映射模型与资源归属（499/失败行也能看到“本来要用哪个上游”）。
 * access_logs.model 是命中条目的对外名（映射），upstream_model 是实际发往上游的
 * 模型名（row.model，未触达上游时也保留「本来要用哪个」）。
 * 字段与 onUpstream 一致；messages/count_tokens 入口不写 endpoint_type。
 * 只使用候选对象上已有的模型/资源键，不读取上游地址或凭据。
 */
export function recordGatewayCandidate(
  res: unknown,
  candidate: unknown,
  setAccessContext: unknown,
) {
  const view = candidate as UpstreamContextInput | null | undefined;
  if (!view?.model) return;
  // 边界：候选对象（由网关候选构造，字段与 onUpstream 同形）；守卫后直接读取。
  const context = view as UpstreamContextInput;
  const setContext = setAccessContext as AccessContextSink;
  setContext(res, {
    model: context.model,
    ...(context.upstreamModel ? { upstreamModel: context.upstreamModel } : {}),
  });
  setUpstreamContext(res, context, setAccessContext, context.includeEndpointType !== false);
}
