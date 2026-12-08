/*
 * 采样收集器（4.11.0）：从网关生命周期只取原始类型快照，响应结束后异步写入。
 * 明确禁止接收 gw/req/res/body/usage/upstreamInfo/aggregate/accessKey 等对象；
 * 对外方法只接收计数、布尔、枚举与名称字符串，并在入口立即落地为快照。
 * 所有监听器与写入都 try/catch；失败只丢样本，不改变响应/SSE/访问日志/用量。
 */
import { moduleLogger } from '../../../infra/logger.js';
import { buildSampleRecord, errorCategoryOf, responseTypeOf, truncateCodeUnits } from './record.js';

const logger = moduleLogger('ai-sampling');
const TOKEN_FIELDS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'];
// 入口即按上限截断 model（S-02）：请求体可达 32MB，不能把原始串保留到 finalize
// 再做码点处理；512 个 UTF-16 单元足够覆盖落库上限（120 码点）。
const MODEL_MAX_UNITS = 512;

function logFailure(requestId, err) {
  try {
    // 只记录 request_id 与失败原因 name/code；不记录任何采样字段值。
    logger.warn('AI 采样写入失败，样本丢弃', {
      requestId: String(requestId || '').slice(0, 64),
      name: err?.name,
      code: err?.code,
    });
  } catch {
    /* 日志失败不影响请求 */
  }
}

function tokensOf(detail) {
  const cache = detail?.cache && typeof detail.cache === 'object' ? detail.cache : {};
  return {
    cacheReadTokens: Math.max(0, Number(cache.read_tokens) || 0),
    cacheWriteTokens: Math.max(0, Number(cache.creation_tokens) || 0),
  };
}

function applyRequestBody(state, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return;
  const messages = Array.isArray(body.messages)
    ? body.messages
    : Array.isArray(body.input)
      ? body.input
      : [];
  const tools = Array.isArray(body.tools)
    ? body.tools
    : Array.isArray(body.functions)
      ? body.functions
      : [];
  state.isStream = body.stream === true;
  state.bodySummary = {
    messageCount: Math.min(100_000, messages.length),
    hasSystem:
      (typeof body.system === 'string' && body.system.length > 0) ||
      (Array.isArray(body.system) && body.system.length > 0) ||
      (typeof body.instructions === 'string' && body.instructions.length > 0),
    toolCount: Math.min(10_000, tools.length),
    maxTokens: Math.min(
      1_000_000_000_000,
      Math.max(0, Math.round(Number(body.max_tokens ?? body.max_output_tokens) || 0)),
    ),
  };
  state.clientModel =
    typeof body.model === 'string' ? truncateCodeUnits(body.model, MODEL_MAX_UNITS) : '';
}

function applyUsage(state, usage) {
  if (!usage || typeof usage !== 'object') return;
  state.usage = {
    model: typeof usage.model === 'string' ? truncateCodeUnits(usage.model, MODEL_MAX_UNITS) : '',
    upstreamModel:
      typeof usage.upstreamModel === 'string'
        ? truncateCodeUnits(usage.upstreamModel, MODEL_MAX_UNITS)
        : '',
    inputTokens: Math.max(0, Number(usage.inputTokens) || 0),
    outputTokens: Math.max(0, Number(usage.outputTokens) || 0),
    ...tokensOf(usage.detail),
    isStream: Boolean(usage.isStream),
    firstByteMs: Math.max(0, Number(usage.firstByteMs) || 0),
    streamError: usage.detail?.stream_error === true,
    noUsageFromUpstream: usage.detail?.no_usage_from_upstream === true,
    stopReason: typeof usage.stopReason === 'string' ? usage.stopReason : '',
  };
}

function usageSourceOf(usage) {
  if (usage?.noUsageFromUpstream) return 'estimated';
  return TOKEN_FIELDS.some((field) => Number(usage?.[field]) > 0) ? 'upstream' : '';
}

function buildRecord(state, { res, aborted, tracker, startedAt, hrtime, clock }) {
  const usage = state.usage;
  const isStream = Boolean(usage?.isStream || state.isStream);
  const snapshot =
    tracker?.snapshot?.({ clientStarted: Boolean(res?.headersSent), isStream }) || {};
  const clientStatus = aborted ? 499 : Number(res?.statusCode) || 0;
  const upstreamStatus = Number(snapshot.upstreamStatus) || 0;
  const attempts = Number(snapshot.attempts) || 0;
  const summary = state.bodySummary || {};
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
    candidateIndex: Number(snapshot.candidateIndex) || 0,
    attempts,
    upstreamStatus,
    clientStatus,
    responseType: responseTypeOf(state.endpointType, isStream),
    usageSource: usageSourceOf(usage),
    firstByteMs: Math.max(0, Number(usage?.firstByteMs) || 0, Number(snapshot.firstByteMs) || 0),
    durationMs: Math.round(Number(hrtime() - startedAt) / 1e6),
    inputTokens: usage?.inputTokens || 0,
    outputTokens: usage?.outputTokens || 0,
    cacheReadTokens: usage?.cacheReadTokens || 0,
    cacheWriteTokens: usage?.cacheWriteTokens || 0,
    messageCount: summary.messageCount || 0,
    hasSystem: Boolean(summary.hasSystem),
    toolCount: summary.toolCount || 0,
    maxTokens: summary.maxTokens || 0,
    stopReason: usage?.stopReason || '',
    errorCategory: errorCategoryOf({
      aborted,
      streamError: Boolean(usage?.streamError),
      clientStatus,
      upstreamStatus,
      attempts,
    }),
    upstreamErrorStatus: clientStatus >= 400 && upstreamStatus >= 400 ? upstreamStatus : 0,
    streamError: Boolean(usage?.streamError),
    abortStage: aborted ? String(snapshot.stage || 'unknown') : '',
  });
}

function applyFields(state, fields) {
  if (!fields || typeof fields !== 'object') return;
  if (fields.resourceId !== undefined) state.resourceId = Number(fields.resourceId) || 0;
  if (fields.resourceName !== undefined) state.resourceName = String(fields.resourceName || '');
}

function attachToResponse(state, res, finalize) {
  try {
    // 响应事件可能早于 handler 的 usage 上报（Fastify inject 下 finish 同步触发）；
    // 统一推迟到当前栈结束后的 setImmediate，既保证写入发生在响应结束之后，
    // 也让 usage 快照先落定。只调度一次，重复 finish/close 不重复写。
    const schedule = (aborted) => {
      if (state.scheduled) return;
      state.scheduled = true;
      setImmediate(() => finalize(res, aborted));
    };
    res.once('finish', () => schedule(false));
    res.once('close', () => schedule(true));
  } catch (err) {
    logFailure(state.requestId, err);
  }
}

function collectorApi(state, finalize) {
  return {
    attach(res) {
      attachToResponse(state, res, finalize);
    },
    setRequestBody(body) {
      try {
        applyRequestBody(state, body);
      } catch {
        /* 摘要失败不影响请求 */
      }
    },
    setSampleFields(fields) {
      try {
        applyFields(state, fields);
      } catch {
        /* 观测失败不影响请求 */
      }
    },
    setUsage(usage) {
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
} = {}) {
  const startedAt = hrtime();
  const state = {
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
    finalized: false,
    scheduled: false,
  };

  function finalize(res, aborted) {
    if (state.finalized) return;
    state.finalized = true;
    const ctx = { res, aborted, tracker, startedAt, hrtime, clock };
    try {
      const record = buildRecord(state, ctx);
      const result = sink(record, limits);
      if (result && typeof result.then === 'function') {
        result.catch((err) => logFailure(state.requestId, err));
      }
    } catch (err) {
      logFailure(state.requestId, err);
    }
  }

  return collectorApi(state, finalize);
}
