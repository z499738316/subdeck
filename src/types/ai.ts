/*
 * AI 协议类型骨架：归属 src/shared/ai/**、AI 网关与 docs/ai-model-types.md；
 * 批次 3a 起被 src/shared/ai/protocol 以 import type 引用（运行期不 import）。
 * 本文件只允许类型声明，不得有运行期 import 或副作用。
 *
 * 动态 JSON/上游响应一律保留 unknown 字段，协议函数内部的 typeof/Array.isArray/
 * Object.hasOwn/Number() 等运行期守卫才是接受/拒绝集合的唯一来源；这里的行类型
 * 只描述字段形状，不做运行期校验，也不替代守卫。
 */
export type AiModelType =
  'chat' | 'embedding' | 'rerank' | 'tts' | 'asr' | 'image' | 'video' | 'moderation';

export type AiProviderProtocol = 'anthropic' | 'openai';

/** 任意 JSON 对象；索引值保持 unknown，读取方必须自行守卫。 */
export interface AiJsonObject {
  [key: string]: unknown;
}

/** 上游 error / SSE / 工具参数等不可信 JSON 的宽类型。 */
export type AiDynamicValue =
  string | number | boolean | null | undefined | AiJsonObject | unknown[];

/** Anthropic 图片 source；字段来自客户端请求体，保留 unknown。 */
export interface AiContentSource {
  type?: unknown;
  media_type?: unknown;
  data?: unknown;
  url?: unknown;
}

/** Anthropic content block 与 OpenAI content part 的联合行类型（协议互转共用）。 */
export interface AiContentBlock {
  type?: unknown;
  text?: unknown;
  thinking?: unknown;
  signature?: unknown;
  id?: unknown;
  name?: unknown;
  input?: unknown;
  source?: AiContentSource | null;
  content?: unknown;
  is_error?: unknown;
  tool_use_id?: unknown;
  image_url?: AiOpenAiImageUrl | null;
  url?: unknown;
}

export interface AiOpenAiImageUrl {
  url?: unknown;
}

/** Anthropic usage 行；数值来自上游 JSON，读取方用 Number/Math.max 归一。 */
export interface AiTokenUsage {
  input_tokens?: unknown;
  output_tokens?: unknown;
  cache_read_input_tokens?: unknown;
  cache_creation_input_tokens?: unknown;
}

/** OpenAI usage 行；prompt_tokens_details.cached_tokens 为常见兼容上游字段。 */
export interface AiOpenAiUsage {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  total_tokens?: unknown;
  cached_tokens?: unknown;
  prompt_tokens_details?: AiOpenAiUsage | null;
}

export interface AiOpenAiFunctionCall {
  id?: unknown;
  name?: unknown;
  arguments?: unknown;
  function?: AiOpenAiFunctionCall | null;
}

export interface AiOpenAiMessage {
  role?: unknown;
  content?: unknown;
  tool_calls?: unknown;
  function_call?: AiOpenAiFunctionCall | null;
  refusal?: unknown;
  name?: unknown;
  tool_call_id?: unknown;
  reasoning_content?: unknown;
}

export interface AiOpenAiChoice {
  index?: unknown;
  message?: AiOpenAiMessage | null;
  delta?: AiOpenAiMessage | null;
  finish_reason?: unknown;
}

export interface AiOpenAiCompletion {
  id?: unknown;
  object?: unknown;
  model?: unknown;
  created?: unknown;
  choices?: unknown;
  usage?: AiOpenAiUsage | null;
}

export interface AiAnthropicMessage {
  id?: unknown;
  type?: unknown;
  role?: unknown;
  model?: unknown;
  content?: unknown;
  stop_reason?: unknown;
  stop_sequence?: unknown;
  usage?: AiTokenUsage | null;
}

export interface AiAnthropicToolChoice {
  type?: unknown;
  name?: unknown;
  disable_parallel_tool_use?: unknown;
}

export interface AiAnthropicRequest {
  model?: unknown;
  system?: unknown;
  messages?: unknown;
  tools?: unknown;
  tool_choice?: AiAnthropicToolChoice | null;
  max_tokens?: unknown;
  temperature?: unknown;
  top_p?: unknown;
  stop_sequences?: unknown;
  metadata?: { user_id?: unknown } | null;
  stream?: unknown;
}

export interface AiResponseFormat {
  type?: unknown;
  json_schema?: { schema?: unknown } | null;
}

export interface AiOpenAiToolChoiceBody {
  function?: { name?: unknown } | null;
  name?: unknown;
}

export interface AiOpenAiRequest {
  model?: unknown;
  messages?: unknown;
  tools?: unknown;
  tool_choice?: AiOpenAiToolChoiceBody | string | null;
  max_tokens?: unknown;
  max_completion_tokens?: unknown;
  temperature?: unknown;
  top_p?: unknown;
  stop?: unknown;
  user?: unknown;
  stream?: unknown;
  parallel_tool_calls?: unknown;
  response_format?: AiResponseFormat | null;
}

/** 端点配置行（资源 ai.endpoints 数组元素）。 */
export interface AiEndpointConfig {
  name?: unknown;
  type?: unknown;
  path?: unknown;
  method?: unknown;
}

/** AI 资源行：网关/目录/TTS 重存判定共用的只读字段集合。 */
export interface AiModelResource {
  endpoints?: unknown;
  protocol?: unknown;
  model?: unknown;
  modelType?: unknown;
  models?: unknown;
  typeConfig?: AiJsonObject;
  baseUrl?: unknown;
  auth?: unknown;
  hasKey?: unknown;
}

/** OpenAI 请求/响应里的多模态 part；image_url 运行时可能是字符串，读取方用 typeof 守卫。 */
export interface AiOpenAiPart {
  type?: unknown;
  text?: unknown;
  image_url?: AiOpenAiImageUrl | null;
  url?: unknown;
}

export interface AiOpenAiToolCall {
  id: string;
  type: string;
  function: { name: string; arguments: string };
}

export interface AiOpenAiToolDef {
  type: string;
  function: { name: unknown; description: unknown; parameters: unknown };
}

export interface AiAnthropicToolDef {
  name: string;
  description: unknown;
  input_schema: unknown;
}

/** readSseEvents(withEvent=true) 的逐帧结果。 */
export interface AiSseEvent {
  event: string;
  data: string;
}

export interface AiAnthropicSseDelta {
  type?: unknown;
  text?: unknown;
  thinking?: unknown;
  partial_json?: unknown;
  stop_reason?: unknown;
}

/** Anthropic SSE 事件（已 JSON.parse 的不可信对象，函数入口保留 typeof 守卫）。 */
export interface AiAnthropicSseEvent {
  type?: unknown;
  index?: unknown;
  message?: AiAnthropicMessage | null;
  content_block?: AiContentBlock | null;
  delta?: AiAnthropicSseDelta | null;
  usage?: AiTokenUsage | null;
  error?: AiJsonObject | null;
}

/** OpenAI Chat Completions chunk；error 在正常 chunk 里可能是占位对象。 */
export interface AiOpenAiChunk {
  error?: string | AiJsonObject;
  choices?: unknown;
  usage?: AiOpenAiUsage | null;
}

/* ---------- AI 计费表达式与节假日（批次 3b） ---------- */

/** 表达式词法 token 公共字段（手写 lexer 产出；index/length 按码点计）。 */
export interface AiExprTokenBase {
  index: number;
  length: number;
}

export interface AiExprNumberToken extends AiExprTokenBase {
  type: 'number';
  value: number;
}

export interface AiExprStringToken extends AiExprTokenBase {
  type: 'string';
  value: string;
}

export interface AiExprIdentToken extends AiExprTokenBase {
  type: 'ident';
  value: string;
}

export interface AiExprOpToken extends AiExprTokenBase {
  type: 'op';
  value: string;
}

export interface AiExprEofToken extends AiExprTokenBase {
  type: 'eof';
  value: '';
}

export type AiExprToken =
  AiExprNumberToken | AiExprStringToken | AiExprIdentToken | AiExprOpToken | AiExprEofToken;

/**
 * 表达式 AST 节点。parser 按节点类型只填对应字段，evaluate/validate 只读；
 * 运行期类型检查由 parser 的 nodeType 与 evaluate 的 typeof 守卫负责，本类型不替代校验。
 */
export interface AiExprNode {
  type: 'number' | 'string' | 'variable' | 'unary' | 'binary' | 'ternary' | 'call';
  nodeType: 'number' | 'boolean' | 'string';
  index: number;
  length: number;
  value?: number | string;
  name?: string;
  op?: string;
  arg?: AiExprNode;
  left?: AiExprNode;
  right?: AiExprNode;
  test?: AiExprNode;
  consequent?: AiExprNode;
  alternate?: AiExprNode;
  args?: AiExprNode[];
}

/**
 * 计费/用量行：网关 detail、访问日志行与试算请求体共用。字段全部来自 JSON，
 * 读取方必须继续用 Number()/typeof/Array.isArray 归一，本类型只描述读取形状。
 */
export interface AiUsageRow {
  [key: string]: unknown;
  input?: unknown;
  output?: unknown;
  cacheRead?: unknown;
  cacheWrite?: unknown;
  protocol?: unknown;
  path?: unknown;
  units?: unknown;
  billingUnit?: unknown;
  unit?: unknown;
  billingUnits?: unknown;
  characters?: unknown;
  audioSeconds?: unknown;
  audio_seconds?: unknown;
  images?: unknown;
  videoSeconds?: unknown;
  video_seconds?: unknown;
  requests?: unknown;
}

/** 北京时间解析结果（固定 UTC+8，不随宿主时区变化）。 */
export interface AiHolidayParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
  date: number;
  dateText: string;
}

/** 严格 YYYY-MM-DD 校验结果。 */
export interface AiHolidayDate {
  year: number;
  month: number;
  day: number;
  weekday: number;
}

/** 单年节假日/调休集合（内置快照与覆盖/远程合并结果共用）。 */
export interface AiHolidayCalendarYear {
  holidays: Set<string>;
  workdays: Set<string>;
}

/** 可求值日历：年份 -> 集合；内置快照与覆盖合并结果结构一致。 */
export interface AiHolidayCalendar {
  years: Map<number, AiHolidayCalendarYear>;
}

/** 北京时间某天的节假日判定结果。 */
export interface AiHolidayDay {
  holiday: boolean;
  workday: boolean;
  missingYear: number | null;
  year: number;
  weekday: number;
  dateText: string;
}

/* ---------- AI 模型目录 / 预算 / 聚合目标（批次 3c） ---------- */

/** 归一后的端点行；四个字段全部由 normalizeAiModelEndpoint 的运行期守卫产出。 */
export interface AiModelEndpoint {
  name: string;
  type: string;
  path: string;
  method: string;
}

/**
 * 行级 pricing 的 12 个已知键；值保持原样（unknown），
 * 读取方继续用 Number()/typeof/isPlainObject 归一，本类型不替代校验。
 */
export interface AiRowPricing {
  mode?: unknown;
  unit?: unknown;
  unitSize?: unknown;
  unitPrice?: unknown;
  input?: unknown;
  output?: unknown;
  cacheWrite?: unknown;
  cacheRead?: unknown;
  request?: unknown;
  multiplier?: unknown;
  configured?: unknown;
  expression?: unknown;
}

/** 归一后的预算值（键顺序即 serializeAiBudget 的序列化顺序）；限额 null 表示不限制。 */
export interface AiBudgetValue {
  enabled: boolean;
  dailyTokens: number | null;
  monthlyTokens: number | null;
  dailyCost: number | null;
  monthlyCost: number | null;
  softPercent: number;
  hardAction: string;
}

/** 预算用量行：数值来自请求/DB JSON，读取方继续用 Number() 归一。 */
export interface AiBudgetUsage {
  tokens?: unknown;
  cost?: unknown;
  costUnknown?: unknown;
  periodType?: unknown;
}

/** 归一后的模型行（resources.ai_models 元素）；未知字段已在归一阶段丢弃。 */
export interface AiModelEntry {
  model: string;
  mappings: string[];
  enabled: boolean;
  type: string;
  endpoints: AiModelEndpoint[];
  pricing?: AiRowPricing;
  budget?: AiBudgetValue;
}

/** 行级有效计费（12 键顺序即展示/导出顺序）。 */
export interface AiEffectivePricing {
  mode: string;
  unit: string;
  unitSize: number;
  unitPrice: number;
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  request: number;
  multiplier: number;
  configured: boolean;
  expression: string;
}

/** 行级计费单位作用域。 */
export interface AiBillingScope {
  type: string;
  unit: string;
  unitSize: number;
  usesResourceUnit: boolean;
  usesRowUnit: boolean;
}

/** 行级计费读取形状：只看行有效类型与原始 pricing（字段来自动态行，读取方自行收窄）。 */
export interface AiBillingRow {
  effectiveType?: unknown;
  type?: unknown;
  pricing?: unknown;
}

/**
 * 有效值视图行（aiModelRowView 返回值）：归一字段 + 派生字段。
 * pricing/budget 在行内未配置时是空对象，读取方必须继续按行级规则判断。
 */
export interface AiModelRow {
  model: string;
  mappings: string[];
  enabled: boolean;
  type: string;
  endpoints: AiModelEndpoint[];
  index: number;
  pricing: Record<string, unknown>;
  budget: Record<string, unknown>;
  effectivePricing: AiEffectivePricing;
  pricingSource: string;
  effectiveType: string;
  effectiveEndpoints: AiModelEndpoint[];
  endpointsInherited: boolean;
  typeInherited: boolean;
  mappingCount: number;
}
