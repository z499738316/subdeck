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
