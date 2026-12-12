import { activeAbortTracker } from '../abort-tracker.js';
import type {
  AiAnthropicMessage,
  AiAnthropicSseDelta,
  AiOpenAiUsage,
  AiTokenUsage,
} from '../../../types/ai.js';

/** 上游响应头读取 seam：fetch Response 与测试注入对象都按 headers.get 形状使用。 */
interface HeaderReader {
  headers?: { get(name: string): string | null } | null;
}

/** OpenAI Responses usage 行；cached 命中同时兼容两种历史字段。 */
interface ResponsesUsageLike {
  input_tokens?: unknown;
  output_tokens?: unknown;
  cached_tokens?: unknown;
  input_tokens_details?: { cached_tokens?: unknown } | null;
}

/** 透传路径嗅探到的 Anthropic SSE 帧（JSON.parse 结果，字段保持 unknown）。 */
interface AnthropicSseFrame {
  type?: unknown;
  message?: AiAnthropicMessage | null;
  usage?: AiTokenUsage | null;
  delta?: AiAnthropicSseDelta | null;
}

interface CreateUsageMetricsOptions {
  isStream?: boolean;
  requestType?: string;
}

interface ReportUsageOptions {
  model?: unknown;
  upstreamModel?: unknown;
}

interface UsageMetrics {
  startedAt: number;
  firstByteAt: number;
  isStream: boolean;
  requestType: string;
  upstreamResponseModel: string;
  upstreamRequestId: string;
  stopReason: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  noUsageFromUpstream: boolean;
  streamError: boolean;
  quotaTokens?: number;
  markFirstByte(): void;
  firstByteMs(): number;
  captureAnthropicUsage(usage: AiTokenUsage | null | undefined): void;
  captureOpenAiUsage(usage: AiOpenAiUsage | null | undefined): void;
  captureResponsesUsage(usage: ResponsesUsageLike | null | undefined): void;
  captureUpstreamModel(value: unknown): void;
  captureStopReason(value: unknown): void;
}

/** onUsage 上报的载荷：detail 只放非敏感补充字段。 */
interface UsagePayload {
  stopReason?: string;
  model: unknown;
  upstreamModel: string;
  inputTokens: number;
  outputTokens: number;
  isStream: boolean;
  firstByteMs: number;
  detail: Record<string, unknown>;
  quotaTokens?: number;
}

function markFirstByte(metrics: UsageMetrics) {
  if (metrics.firstByteAt) return;
  metrics.firstByteAt = Date.now();
  try {
    // 499 排障：断开前已观测到上游首数据/完整响应体时保留耗时（只记第一次）。
    activeAbortTracker()?.upstreamFirstData(firstByteMsOf(metrics));
  } catch {
    /* 观测失败不影响指标采集 */
  }
}

function firstByteMsOf(metrics: UsageMetrics) {
  return metrics.firstByteAt ? Math.max(0, metrics.firstByteAt - metrics.startedAt) : 0;
}

/** Anthropic usage（message_start / message_delta / 非流式 body.usage），last-wins。 */
function captureAnthropicUsage(metrics: UsageMetrics, usage: AiTokenUsage | null | undefined) {
  if (!usage || typeof usage !== 'object') return;
  if (usage.input_tokens != null) {
    metrics.inputTokens = Math.max(0, Number(usage.input_tokens) || 0);
  }
  // message_delta 的 output_tokens 是累计值，最后一帧为准（last-wins）。
  if (usage.output_tokens != null) {
    metrics.outputTokens = Math.max(0, Number(usage.output_tokens) || 0);
  }
  if (usage.cache_read_input_tokens != null) {
    metrics.cacheReadTokens = Math.max(0, Number(usage.cache_read_input_tokens) || 0);
  }
  if (usage.cache_creation_input_tokens != null) {
    metrics.cacheCreationTokens = Math.max(0, Number(usage.cache_creation_input_tokens) || 0);
  }
}

/** OpenAI usage（body.usage / 流式末帧），last-wins。 */
function captureOpenAiUsage(metrics: UsageMetrics, usage: AiOpenAiUsage | null | undefined) {
  if (!usage || typeof usage !== 'object') return;
  if (usage.prompt_tokens != null) {
    metrics.inputTokens = Math.max(0, Number(usage.prompt_tokens) || 0);
  }
  if (usage.completion_tokens != null) {
    metrics.outputTokens = Math.max(0, Number(usage.completion_tokens) || 0);
  }
  const cached = usage.prompt_tokens_details?.cached_tokens ?? usage.cached_tokens;
  if (cached != null) metrics.cacheReadTokens = Math.max(0, Number(cached) || 0);
}

/** OpenAI Responses usage：input_tokens / output_tokens，last-wins。 */
function captureResponsesUsage(
  metrics: UsageMetrics,
  usage: ResponsesUsageLike | null | undefined,
) {
  if (!usage || typeof usage !== 'object') return;
  if (usage.input_tokens != null) {
    metrics.inputTokens = Math.max(0, Number(usage.input_tokens) || 0);
  }
  if (usage.output_tokens != null) {
    metrics.outputTokens = Math.max(0, Number(usage.output_tokens) || 0);
  }
  const cached = usage.input_tokens_details?.cached_tokens ?? usage.cached_tokens;
  if (cached != null) metrics.cacheReadTokens = Math.max(0, Number(cached) || 0);
}

/**
 * 上游响应体里的模型名（可能带日期后缀）只放 detail.upstream_response_model；
 * access_logs.upstream_model 统一为实际发往上游的模型名（映射后，见 reportUsage）。
 */
function captureUpstreamModel(metrics: UsageMetrics, value: unknown) {
  if (typeof value === 'string' && value.trim()) {
    metrics.upstreamResponseModel = value.trim().slice(0, 120);
  }
}

function createUsageMetrics({
  isStream = false,
  requestType = 'messages',
}: CreateUsageMetricsOptions = {}) {
  const metrics: UsageMetrics = {
    startedAt: Date.now(),
    firstByteAt: 0,
    isStream,
    requestType,
    upstreamResponseModel: '',
    upstreamRequestId: '',
    stopReason: '',
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    noUsageFromUpstream: false,
    // 流式中途出现 error 帧（含降级输出）时置 true；只记布尔标记，
    // 错误报文原文不落库（维持安全取舍），detail.stream_error 供日志筛查。
    streamError: false,
    /** 首个上游数据帧（流式）或完整响应体（非流式）到达时调用，只记第一次。 */
    markFirstByte() {
      markFirstByte(this);
    },
    firstByteMs() {
      return firstByteMsOf(this);
    },
    captureAnthropicUsage(usage) {
      captureAnthropicUsage(this, usage);
    },
    captureOpenAiUsage(usage) {
      captureOpenAiUsage(this, usage);
    },
    captureResponsesUsage(usage) {
      captureResponsesUsage(this, usage);
    },
    captureUpstreamModel(value) {
      captureUpstreamModel(this, value);
    },
    /** 只记归一前的原始字段值（枚举归一在采样层做），不保留响应体引用。 */
    captureStopReason(value) {
      if (value === undefined || value === null) return;
      const text = String(value).trim().slice(0, 64);
      if (text) this.stopReason = text;
    },
  };
  return metrics;
}

/**
 * 从 Anthropic 原始 SSE 块里嗅探 message_start / message_delta 帧采集 usage。
 * 透传路径不做完整解析：只对含关键字的块尝试一次 JSON.parse，失败静默跳过，
 * 绝不因为指标采集影响转发。
 */
function captureAnthropicSseBlock(block: string, metrics: UsageMetrics | null | undefined) {
  if (!metrics) return;
  metrics.markFirstByte();
  if (!block.includes('message_start') && !block.includes('message_delta')) return;
  const dataLine = block.split('\n').find((line) => line.startsWith('data:'));
  if (!dataLine) return;
  try {
    const rawEvent: unknown = JSON.parse(dataLine.slice(5).trim());
    // 边界：帧来自不可信 JSON；非对象与 base 的可选链访问同样不产生任何采集。
    if (!rawEvent || typeof rawEvent !== 'object') return;
    const event = rawEvent as AnthropicSseFrame;
    if (event.type === 'message_start') {
      metrics.captureAnthropicUsage(event.message?.usage);
      metrics.captureUpstreamModel(event.message?.model);
    } else if (event.type === 'message_delta') {
      metrics.captureAnthropicUsage(event.usage);
      // message_delta.delta.stop_reason：只取字符串枚举后立刻丢弃整帧。
      metrics.captureStopReason(event.delta?.stop_reason);
    }
  } catch {
    /* 指标采集失败不影响流转发 */
  }
}

/** 从上游响应头提取请求 ID（只取头值本身，不含地址或鉴权信息）。 */
function captureUpstreamRequestId(
  response: HeaderReader | null | undefined,
  metrics: UsageMetrics | null | undefined,
) {
  if (!metrics || typeof response?.headers?.get !== 'function') return;
  const id =
    response.headers.get('request-id') ||
    response.headers.get('x-request-id') ||
    response.headers.get('anthropic-request-id') ||
    '';
  if (id) metrics.upstreamRequestId = String(id).slice(0, 120);
}

/**
 * 响应写完后把指标经 onUsage 回调上报给 server.js（setAccessContext）。
 * upstreamModel 是调用方传入的实际发往上游的模型名（命中行 model）；上游响应体
 * 回显的模型名只进 detail.upstream_response_model，不覆盖列语义。
 * detail 只放非敏感的补充字段；cache 仅在非零时写入，避免每条日志都带两个 0 键。
 * 上报失败静默吞掉，绝不影响网关响应。
 */
function reportUsage(
  onUsage: unknown,
  metrics: UsageMetrics | null | undefined,
  { model = '', upstreamModel = '' }: ReportUsageOptions = {},
) {
  if (typeof onUsage !== 'function' || !metrics) return;
  try {
    const detail: Record<string, unknown> = { request_type: metrics.requestType };
    if (metrics.cacheReadTokens > 0 || metrics.cacheCreationTokens > 0) {
      detail.cache = {
        read_tokens: metrics.cacheReadTokens,
        creation_tokens: metrics.cacheCreationTokens,
      };
    }
    const sentModel = String(upstreamModel || '').slice(0, 120);
    if (metrics.upstreamResponseModel && metrics.upstreamResponseModel !== sentModel) {
      detail.upstream_response_model = metrics.upstreamResponseModel;
    }
    if (metrics.upstreamRequestId) detail.upstream_request_id = metrics.upstreamRequestId;
    if (metrics.noUsageFromUpstream) detail.no_usage_from_upstream = true;
    if (metrics.streamError) detail.stream_error = true;
    const payload: UsagePayload = {
      ...(metrics.stopReason ? { stopReason: metrics.stopReason } : {}),
      model,
      upstreamModel: sentModel,
      inputTokens: metrics.inputTokens,
      outputTokens: metrics.outputTokens,
      isStream: metrics.isStream,
      firstByteMs: metrics.firstByteMs(),
      detail,
    };
    const quotaTokens = metrics.quotaTokens;
    if (typeof quotaTokens === 'number' && Number.isFinite(quotaTokens) && quotaTokens > 0) {
      payload.quotaTokens = Math.round(quotaTokens);
    }
    onUsage(payload);
  } catch {
    /* 访问日志上报失败不能影响网关响应 */
  }
}

export { createUsageMetrics, captureAnthropicSseBlock, captureUpstreamRequestId, reportUsage };
