/*
 * AI 请求采样：端点映射、白名单快照与枚举归一（4.11.0）。
 * 只接收原始类型/计数；不接收 gw、req、res、body、usage、upstreamInfo、aggregate、
 * accessKey 等对象，也不对它们做序列化。纯函数，便于单测。
 */

/** 快照输入读取视图：字段保持 unknown，由各列做运行期守卫/转换。 */
interface SampleSnapshot {
  [key: string]: unknown;
}

/** 请求体读取视图：只读取摘要所需的计数/布尔来源，不复制内容。 */
interface RequestBodyView {
  messages?: unknown;
  input?: unknown;
  system?: unknown;
  instructions?: unknown;
  tools?: unknown;
  functions?: unknown;
  max_tokens?: unknown;
  max_output_tokens?: unknown;
}

/** 落库行形状：32 列快照值全部为字符串或数字（键序由返回字面量固定）。 */
interface SampleRecordRow {
  createdAt: string;
  [column: string]: string | number;
}

const CONTROL_PATTERN = /[\p{Cc}\p{Cf}]/gu;

/**
 * 按 UTF-16 单元截断且不切断代理对；不分配码点数组，供超大请求字段先做
 * 有界处理（S-02：model 字段可达 32MB，禁止全量 `Array.from`）。
 */
export function truncateCodeUnits(value: unknown, maxUnits: unknown) {
  const text = typeof value === 'string' ? value : String(value ?? '');
  const limit = Math.max(0, Math.floor(Number(maxUnits) || 0));
  if (text.length <= limit) return text;
  let end: number = limit;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

/** 名称类字段：去控制/格式字符、trim、按码点限长；空返回空串。 */
export function cleanName(value: unknown, max: unknown = 120) {
  const limit = Math.max(1, Math.floor(Number(max) || 1));
  // 一个码点最多 2 个 UTF-16 单元：先做保守上界截断，避免对超大输入做
  // 全量扫描/分配（S-02）；随后只做有界码点迭代，最多收集 limit 个码点。
  const bounded = truncateCodeUnits(String(value ?? ''), limit * 2);
  const text = bounded.replace(CONTROL_PATTERN, '').trim();
  if (!text) return '';
  let result: string = '';
  let count: number = 0;
  for (const point of text) {
    if (count >= limit) break;
    result += point;
    count += 1;
  }
  return result;
}

/** 只采样实际推理请求；元数据、探活、视频查询/下载与 OPTIONS 一律返回空。 */
export function endpointTypeOf(rest: unknown, method: unknown = 'POST') {
  if (method !== 'POST') return '';
  switch (rest) {
    case '/v1/messages':
      return 'messages';
    case '/v1/chat/completions':
      return 'chat';
    case '/v1/responses':
    case '/v1/responses/compact':
      return 'responses';
    case '/v1/embeddings':
      return 'embeddings';
    case '/v1/rerank':
      return 'rerank';
    case '/v1/moderations':
      return 'moderation';
    case '/v1/audio/speech':
      return 'tts';
    case '/v1/audio/transcriptions':
      return 'asr';
    case '/v1/images/generations':
      return 'image';
    case '/v1/videos':
      return 'video';
    default:
      return '';
  }
}

export function protocolOf(endpointType: unknown) {
  if (endpointType === 'messages') return 'anthropic';
  return endpointType ? 'openai' : '';
}

const BINARY_CONTENT_PREFIX = /^(?:audio|video|image|font)\//i;
const BINARY_CONTENT_TYPES = new Set([
  'application/octet-stream',
  'application/pdf',
  'application/zip',
  'application/gzip',
]);

/**
 * 采样 responseType 反映真实写出的响应载荷：
 * 未写出响应（headersSent=false）为空；SSE→sse；音频/二进制→binary；其余 JSON→json。
 */
export function responseTypeOf(headersSent: unknown, contentType: unknown) {
  if (!headersSent) return '';
  const type = String(contentType ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (type === 'text/event-stream') return 'sse';
  if (BINARY_CONTENT_PREFIX.test(type) || BINARY_CONTENT_TYPES.has(type)) return 'binary';
  return 'json';
}

const ANTHROPIC_STOP = new Set([
  'end_turn',
  'max_tokens',
  'stop_sequence',
  'tool_use',
  'stop',
  'length',
  'content_filter',
]);

/** 上游 stop_reason/finish_reason 归一；未知值归一为 other，缺失留空。 */
export function normalizeStopReason(value: unknown) {
  const text = String(value ?? '')
    .trim()
    .toLowerCase();
  if (!text) return '';
  if (ANTHROPIC_STOP.has(text)) return text;
  if (text === 'tool_calls' || text === 'function_call') return 'tool_use';
  if (text === 'end_turn' || text === 'stop') return text;
  if (text === 'max_tokens' || text === 'length') return text;
  return 'other';
}

/** 请求摘要只保留计数/布尔，不复制任何消息或工具内容。 */
export function summarizeRequestBody(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { messageCount: 0, hasSystem: false, toolCount: 0, maxTokens: 0 };
  }
  // 边界：请求体 JSON 对象；字段保持 unknown，只读取摘要所需形状。
  const view = body as RequestBodyView;
  const messages = Array.isArray(view.messages)
    ? view.messages
    : Array.isArray(view.input)
      ? view.input
      : [];
  const hasSystem =
    (typeof view.system === 'string' && view.system.length > 0) ||
    (Array.isArray(view.system) && view.system.length > 0) ||
    (typeof view.instructions === 'string' && view.instructions.length > 0);
  const tools = Array.isArray(view.tools)
    ? view.tools
    : Array.isArray(view.functions)
      ? view.functions
      : [];
  const maxTokens = Math.max(0, Math.round(Number(view.max_tokens ?? view.max_output_tokens) || 0));
  return {
    messageCount: Math.min(100_000, messages.length),
    hasSystem: Boolean(hasSystem),
    toolCount: Math.min(10_000, tools.length),
    maxTokens: Math.min(1_000_000_000_000, maxTokens),
  };
}

function clampInt(value: unknown, max: number) {
  const number = Math.round(Number(value) || 0);
  return Math.min(max, Math.max(0, number));
}

function enumOf(value: unknown, allowed: readonly string[], fallback: string = '') {
  const text = String(value ?? '');
  return allowed.includes(text) ? text : fallback;
}

const PROTOCOLS = ['', 'anthropic', 'openai'];
const ENDPOINTS = [
  '',
  'messages',
  'chat',
  'responses',
  'embeddings',
  'rerank',
  'tts',
  'asr',
  'image',
  'video',
  'moderation',
];
const RESPONSE_TYPES = ['', 'json', 'sse', 'binary'];
const USAGE_SOURCES = ['', 'upstream', 'estimated'];
const STOP_REASONS = ['', ...ANTHROPIC_STOP, 'other'];
const ERROR_CATEGORIES = [
  'none',
  'stream_mid_error',
  'upstream_rate_limited',
  'upstream_rejected',
  'upstream_auth_address',
  'upstream_unavailable',
  'gateway_internal',
  'client_abort',
];
const ABORT_STAGES = [
  '',
  'pre_upstream',
  'awaiting_upstream_headers',
  'upstream_responded',
  'streaming',
  'writing_response',
  'unknown',
];

/**
 * 显式白名单快照 → 表列。调用方只能传这些原始字段；
 * 未列出的键一律忽略，保证不会夹带正文/头/密钥对象。
 */
export function buildSampleRecord(snapshot: SampleSnapshot = {}): SampleRecordRow {
  const source: SampleSnapshot = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const createdAt =
    typeof source.createdAt === 'string' && source.createdAt
      ? source.createdAt
      : new Date().toISOString();
  return {
    createdAt,
    requestId: cleanName(source.requestId, 64),
    aggregateId: clampInt(source.aggregateId, 2_147_483_647),
    aggregateName: cleanName(source.aggregateName, 120),
    resourceId: clampInt(source.resourceId, 2_147_483_647),
    resourceName: cleanName(source.resourceName, 120),
    clientModel: cleanName(source.clientModel, 120),
    upstreamModel: cleanName(source.upstreamModel, 120),
    protocol: enumOf(source.protocol, PROTOCOLS),
    endpointType: enumOf(source.endpointType, ENDPOINTS),
    isStream: source.isStream ? 1 : 0,
    candidateIndex: clampInt(source.candidateIndex, 999),
    attempts: clampInt(source.attempts, 999),
    upstreamStatus: clampInt(source.upstreamStatus, 999),
    clientStatus: clampInt(source.clientStatus, 999),
    responseType: enumOf(source.responseType, RESPONSE_TYPES),
    usageSource: enumOf(source.usageSource, USAGE_SOURCES),
    firstByteMs: clampInt(source.firstByteMs, 86_400_000),
    durationMs: clampInt(source.durationMs, 86_400_000),
    inputTokens: clampInt(source.inputTokens, 1_000_000_000_000),
    outputTokens: clampInt(source.outputTokens, 1_000_000_000_000),
    cacheReadTokens: clampInt(source.cacheReadTokens, 1_000_000_000_000),
    cacheWriteTokens: clampInt(source.cacheWriteTokens, 1_000_000_000_000),
    messageCount: clampInt(source.messageCount, 100_000),
    hasSystem: source.hasSystem ? 1 : 0,
    toolCount: clampInt(source.toolCount, 10_000),
    maxTokens: clampInt(source.maxTokens, 1_000_000_000_000),
    stopReason: enumOf(normalizeStopReason(source.stopReason), STOP_REASONS),
    errorCategory: enumOf(source.errorCategory, ERROR_CATEGORIES, 'none'),
    upstreamErrorStatus: clampInt(source.upstreamErrorStatus, 999),
    streamError: source.streamError ? 1 : 0,
    abortStage: enumOf(source.abortStage, ABORT_STAGES),
  };
}

/** 错误类别输入读取视图：计数/布尔；默认值保持原 destructuring 语义。 */
interface ErrorCategoryInput {
  aborted?: boolean;
  streamError?: boolean;
  clientStatus?: number;
  upstreamStatus?: number;
  attempts?: number;
}

/**
 * 固定错误类别：成功 none；客户端中断；流式中途错误；上游按状态码归类；
 * 未触达上游的网关拒绝/本地错误统一 gateway_internal（不含详情）。
 */
export function errorCategoryOf({
  aborted = false,
  streamError = false,
  clientStatus = 0,
  upstreamStatus = 0,
  attempts = 0,
}: ErrorCategoryInput = {}) {
  if (aborted) return 'client_abort';
  if (streamError) return 'stream_mid_error';
  if (clientStatus >= 200 && clientStatus < 400 && !streamError) return 'none';
  if (upstreamStatus === 429) return 'upstream_rate_limited';
  if (upstreamStatus === 401 || upstreamStatus === 403) return 'upstream_auth_address';
  if (upstreamStatus >= 500) return 'upstream_unavailable';
  if (upstreamStatus >= 400) return 'upstream_rejected';
  if (clientStatus === 0 && attempts === 0) return 'gateway_internal';
  if (clientStatus >= 400) return attempts === 0 ? 'gateway_internal' : 'upstream_rejected';
  return 'none';
}

export { ERROR_CATEGORIES, STOP_REASONS };
