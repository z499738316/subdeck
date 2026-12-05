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
import { MAX_BILLING_COST } from '../../../shared/ai/pricing/cost.js';
import { hasForbiddenTierChar } from '../../../shared/ai/pricing/parser.js';
import { errText, moduleLogger } from '../../../infra/logger.js';

// 通知接入失败只记聚合 id/requestId 与去 URL、截断的错误摘要；logger 可注入（测试用）。
const LOG_MODULE = 'ai-gateway';
const gatewayLogger = moduleLogger(LOG_MODULE);

/**
 * 网关失败请求的日志标注：detail.error 三件套（1.13.0）。
 * type 区分错误来源；code 是上游原始状态码（拿不到为 0）；status_code 是网关
 * 回给客户端的状态码。只记状态与分类，不记上游响应体或地址。
 */
export function recordGatewayError(res, err, setAccessContext) {
  const isUpstream = err instanceof AiUpstreamError;
  setAccessContext(res, {
    detail: {
      error: {
        type: isUpstream
          ? 'upstream_error'
          : err instanceof HttpError
            ? 'http_error'
            : 'internal_error',
        code: isUpstream ? Number(err.upstreamStatus) || 0 : 0,
        status_code: Number(err.status) || 0,
      },
    },
  });
}

const COST_MODES = new Set(['usage', 'per_request', 'per_unit', 'expression']);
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
function costFreeDetail(detail) {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return {};
  const copy = {};
  for (const [key, value] of Object.entries(detail)) {
    if (!COST_DETAIL_KEYS.has(key)) copy[key] = value;
  }
  return copy;
}

/** onUsage 回调：把 ai-gateway 采集的消耗指标写进访问日志上下文。 */
export function applyAiUsage(res, usage, setAccessContext) {
  setAccessContext(res, {
    model: usage.model || '',
    upstreamModel: usage.upstreamModel || '',
    inputTokens: usage.inputTokens || 0,
    outputTokens: usage.outputTokens || 0,
    isStream: Boolean(usage.isStream),
    firstByteMs: usage.firstByteMs || 0,
    detail: costFreeDetail(usage.detail),
  });
}

/**
 * onUpstreamKey 回调：每次真正发出上游请求前记录本次密钥标识。只写 id 与
 * 清洗后的名称；auth=none 记 id=0 且不写名称。上游密钥内容、打码值、
 * key_cipher 与上游地址绝不进入上下文。
 */
export function recordGatewayUpstreamKey(res, key, setAccessContext) {
  const id = key?.id === 'none' ? 0 : Number(key?.id);
  if (!Number.isSafeInteger(id) || id < 0) return;
  const name = id > 0 ? cleanUpstreamKeyName(key?.name) : '';
  setAccessContext(res, {
    detail: { upstream_key_id: id, upstream_key_name: name || undefined },
  });
}

/**
 * onUpstream 回调：记录上游模型与资源归属。聚合网关的 target_name 是聚合名，
 * 上游资源名另存 detail（1.13.0）；resource_id/slug 是稳定归属键（1.13.2）。
 * messages 入口不写 endpoint_type，其余对话入口写 endpoint_type。
 */
export function setUpstreamContext(res, upstream, setAccessContext, includeEndpointType = true) {
  const detail = {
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
  setAccessContext(res, { detail });
}

/** 合法金额：JSON 数字、有限、不小于 0、不超过单次上限（与统计侧同一判定）。 */
function isLegalCost(value) {
  return (
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_BILLING_COST
  );
}

/** cost_tier 写入前再收一道：trim 后非空、1–32 个码点、不含控制字符/引号/反斜杠。 */
function normalizeCostTier(value) {
  if (typeof value !== 'string') return undefined;
  const tier = value.trim();
  if (!tier || Array.from(tier).length > 32 || hasForbiddenTierChar(tier)) return undefined;
  return tier;
}

/** 只显式构造五个费用键；三态互斥，未计费优先于费用未知。 */
function buildCostDetail(costInfo) {
  if (!costInfo || typeof costInfo !== 'object') return null;
  if (costInfo.billable === false) return { cost_unbilled: true };
  if (costInfo.costUnknown) return { cost_unknown: true };
  if (!COST_MODES.has(costInfo.mode)) return { cost_unknown: true };
  if (!isLegalCost(costInfo.cost)) return { cost_unknown: true };
  const detail = { cost: costInfo.cost, cost_mode: costInfo.mode };
  if (costInfo.mode === 'expression') {
    const tier = normalizeCostTier(costInfo.tier);
    if (tier) detail.cost_tier = tier;
  }
  return detail;
}

export function recordGatewayUsage({
  aggregate,
  upstreamInfo,
  usage,
  path,
  res,
  setAccessContext,
  recordUsage,
  buildDetail = buildCostDetail,
}) {
  if (!aggregate?.id || !upstreamInfo?.resource?.id) return;
  const detail = usage?.detail && typeof usage.detail === 'object' ? usage.detail : {};
  let costInfo = null;
  try {
    if (typeof recordUsage !== 'function') return;
    costInfo = recordUsage({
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
    });
  } catch {
    /* 计数失败不影响响应；拿不到当次费用结果时不写费用键 */
  }
  // 构造与写入都不能把异常抛给响应路径（S-13）；失败时这一行不带任何费用键，
  // 计数表已累加完，保持不动。buildDetail 仅供测试注入，生产默认 buildCostDetail。
  try {
    const costDetail = buildDetail(costInfo);
    if (costDetail && typeof setAccessContext === 'function') {
      setAccessContext(res, { detail: costDetail });
    }
  } catch (err) {
    // 只记固定文案与 id/name/code，不记 message、detail、usage 或上游信息。
    gatewayLogger.warn('AI 费用定格写入访问日志失败', {
      aggregateId: aggregate.id,
      resourceId: upstreamInfo.resource.id,
      requestId: typeof detail.request_id === 'string' ? detail.request_id : '',
      errorName: err?.name,
      errorCode: err?.code,
    });
  }
}

/**
 * AI 报错通知的失败字段：只保留来源枚举与数字状态码，绝不携带异常
 * message/detail、上游响应、URL 或请求内容。
 */
export function gatewayFailureFields(err) {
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
}) {
  let reported = false;
  const model = typeof body?.model === 'string' ? body.model.trim() : '';
  return (failure) => {
    if (reported) return;
    // 客户端中途断开（访问日志记 499）不计入，避免把主动取消当成上游故障。
    if (failure?.streamError && (!res.writableEnded || res.destroyed)) return;
    reported = true;
    if (typeof notifyFailure !== 'function') return;
    try {
      notifyFailure({
        aggregateId: aggregate.id,
        aggregateName: aggregate.name,
        model,
        requestId,
        ...failure,
      });
    } catch (err) {
      moduleLogger(LOG_MODULE, logger).warn('AI 报错通知接入失败', {
        aggregateId: aggregate?.id,
        requestId,
        error: errText(err),
      });
    }
  };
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
export function recordGatewayRequestBody(res, body, setAccessContext, { stream } = {}) {
  const clientModel = typeof body?.model === 'string' ? body.model.trim().slice(0, 120) : '';
  const detail = {};
  if (clientModel) detail.client_model = clientModel;
  if (body && typeof body === 'object' && body.safeguards != null) detail.has_safeguards = true;
  // 客户端流式意图在请求体解析后即落列：失败/断开的 499 行也能区分流式与否。
  setAccessContext(res, typeof stream === 'boolean' ? { detail, isStream: stream } : { detail });
}

/**
 * 候选项选定即写映射模型与资源归属（499/失败行也能看到“本来要用哪个上游”）。
 * access_logs.model 是命中条目的对外名（映射），upstream_model 是实际发往上游的
 * 模型名（row.model，未触达上游时也保留「本来要用哪个」）。
 * 字段与 onUpstream 一致；messages/count_tokens 入口不写 endpoint_type。
 * 只使用候选对象上已有的模型/资源键，不读取上游地址或凭据。
 */
export function recordGatewayCandidate(res, candidate, setAccessContext) {
  if (!candidate?.model) return;
  setAccessContext(res, {
    model: candidate.model,
    ...(candidate.upstreamModel ? { upstreamModel: candidate.upstreamModel } : {}),
  });
  setUpstreamContext(res, candidate, setAccessContext, candidate.includeEndpointType !== false);
}
