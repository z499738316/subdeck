/*
 * 公开网关的访问日志上下文与用量落库。
 *
 * 行为基线是 server.js 中 `/cc` 内联实现（1.34.1）：日志字段、detail 键名、
 * 失败通知的一次性语义与脱敏口径都逐字保留。setAccessContext 由调用方注入，
 * 避免模块反向 import server.js；recordAiUsage / recordAiGatewayFailure 属于
 * 同模块依赖，直接 import，不重复注入。
 */
import { HttpError } from '../../../errors.js';
import { cleanUpstreamKeyName } from '../../../infra/access-log-detail.js';
import { recordAiGatewayFailure } from '../alerts.js';
import { AiUpstreamError } from '../errors.js';
import { recordAiUsage } from '../usage/index.js';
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

/** onUsage 回调：把 ai-gateway 采集的消耗指标写进访问日志上下文。 */
export function applyAiUsage(res, usage, setAccessContext) {
  setAccessContext(res, {
    model: usage.model || '',
    upstreamModel: usage.upstreamModel || '',
    inputTokens: usage.inputTokens || 0,
    outputTokens: usage.outputTokens || 0,
    isStream: Boolean(usage.isStream),
    firstByteMs: usage.firstByteMs || 0,
    detail: usage.detail || {},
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

export function recordGatewayUsage({ aggregate, upstreamInfo, usage, path }) {
  if (!aggregate?.id || !upstreamInfo?.resource?.id) return;
  const detail = usage?.detail && typeof usage.detail === 'object' ? usage.detail : {};
  try {
    recordAiUsage({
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
    /* 计数失败不影响响应 */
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
  logger = gatewayLogger,
}) {
  let reported = false;
  const model = typeof body?.model === 'string' ? body.model.trim() : '';
  return (failure) => {
    if (reported) return;
    // 客户端中途断开（访问日志记 499）不计入，避免把主动取消当成上游故障。
    if (failure?.streamError && (!res.writableEnded || res.destroyed)) return;
    reported = true;
    try {
      recordAiGatewayFailure({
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
