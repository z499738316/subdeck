import { randomUUID } from 'node:crypto';
import { MAX_ANTHROPIC_TOKENS } from '../constants.js';

export { withDefaultThinkingDisabled } from './thinking.js';

// Anthropic 当前的 thinking 类型：旧模型的 enabled/disabled、4.6+ 的 adaptive，
// 以及 Sonnet 5.5 的 between_tools。网关只做结构校验，具体模型支持哪些类型交给上游判断。
const THINKING_TYPES = new Set(['enabled', 'disabled', 'adaptive', 'between_tools']);

/** 入站请求体视图：字段来自不可信 JSON，读取前仍按 base 的 typeof/Array.isArray 守卫。 */
interface MessagesBodyView {
  messages?: MessageView[];
  model?: unknown;
  max_tokens?: unknown;
  thinking?: unknown;
  tool_choice?: { type?: unknown } | null;
}

interface MessageView {
  role?: unknown;
  content?: unknown;
}

interface ThinkingView {
  type?: unknown;
  budget_tokens?: unknown;
}

interface ValidateOptions {
  requireMaxTokens?: boolean;
}

interface ValidateThinkingOptions {
  requireMaxTokens: boolean;
}

interface HeaderWriter {
  setHeader(name: string, value: string): unknown;
}

function validateThinking(body: MessagesBodyView, { requireMaxTokens }: ValidateThinkingOptions) {
  if (body.thinking === undefined || body.thinking === null) return null;
  const thinking = body.thinking;
  if (!thinking || typeof thinking !== 'object' || Array.isArray(thinking)) {
    return 'thinking 必须是对象';
  }
  // 边界：thinking 来自不可信 JSON；上面的对象/非数组守卫之后按本地视图读取。
  const value = thinking as ThinkingView;
  if (typeof value.type !== 'string' || !THINKING_TYPES.has(value.type)) {
    return 'thinking.type 只能是 enabled、disabled、adaptive 或 between_tools';
  }
  // 只有旧式手工预算需要校验；adaptive / between_tools 的深度由 output_config.effort 控制。
  if (value.type !== 'enabled') return null;
  const budgetTokens = value.budget_tokens;
  if (!Number.isInteger(budgetTokens) || typeof budgetTokens !== 'number' || budgetTokens < 1) {
    return 'thinking.budget_tokens 必须是正整数';
  }
  const maxTokens = body.max_tokens;
  if (
    requireMaxTokens &&
    typeof maxTokens === 'number' &&
    Number.isInteger(maxTokens) &&
    budgetTokens >= maxTokens
  ) {
    return 'thinking.budget_tokens 必须小于 max_tokens';
  }
  const choice = body.tool_choice;
  if (
    requireMaxTokens &&
    choice &&
    typeof choice === 'object' &&
    (choice.type === 'any' || choice.type === 'tool')
  ) {
    return '开启 thinking 时 tool_choice 不能使用 any 或 tool，请改用 auto 或关闭 thinking';
  }
  return null;
}

/**
 * Anthropic Messages 入口的最小 schema 校验。
 * 只拦截会导致上游延迟报错或行为不一致的字段，不深入校验厂商扩展内容块。
 */
export function validateAnthropicMessagesBody(
  body: unknown,
  { requireMaxTokens = true }: ValidateOptions = {},
) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return '请求体必须是 JSON 对象';
  }
  // 边界：入站 HTTP body（不可信 JSON）；对象/非数组守卫之后按本地视图读取。
  const request = body as MessagesBodyView;
  if (!Array.isArray(request.messages) || request.messages.length === 0) {
    return '请求体必须包含非空的 messages 数组';
  }
  if (typeof request.model !== 'string' || !request.model.trim()) {
    return 'model 必须是非空字符串';
  }
  for (const [index, message] of request.messages.entries()) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return 'messages 中的每一项都必须是对象';
    }
    if (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'system') {
      return 'messages 的 role 只能是 user、assistant 或 system';
    }
    // 官方协议只允许 system 出现在顶层参数或对话中段；首条 system 没有对应的
    // 上游语义，部分中转会把它当普通消息甚至渲染出模板残片，必须在入站拦下。
    if (index === 0 && message.role === 'system') {
      return 'messages 的首条消息不能是 system，请改用顶层 system 字段';
    }
    if (typeof message.content !== 'string' && !Array.isArray(message.content)) {
      return '每条消息都必须包含 content 字符串或内容块数组';
    }
  }
  if (requireMaxTokens) {
    const maxTokens = request.max_tokens;
    if (
      !Number.isInteger(maxTokens) ||
      typeof maxTokens !== 'number' ||
      maxTokens < 1 ||
      maxTokens > MAX_ANTHROPIC_TOKENS
    ) {
      return `max_tokens 必须是 1 到 ${MAX_ANTHROPIC_TOKENS} 之间的整数`;
    }
  }
  return validateThinking(request, { requireMaxTokens });
}

/** 收集客户端提供的全部网关凭证；任意一个匹配聚合访问密钥即可通过。 */
export function collectGatewayTokens(
  headers: Record<string, string | string[] | undefined> = {},
  queryToken: unknown = '',
) {
  const tokens: string[] = [];
  const add = (value: unknown) => {
    const text = String(value || '').trim();
    if (text && !tokens.includes(text)) tokens.push(text);
  };
  add(headers['x-api-key']);
  const authorization = String(headers.authorization || '');
  if (/^Bearer\s+/i.test(authorization)) {
    add(authorization.replace(/^Bearer\s+/i, ''));
  }
  add(headers['x-access-token']);
  add(queryToken);
  return tokens;
}

// Anthropic Messages 从 2023-06-01 起稳定提供；更早的版本值没有对应协议。
const ANTHROPIC_MIN_SUPPORTED_VERSION = '2023-06-01';

/**
 * 校验入站 anthropic-version。缺省放行（转发时按默认版本补全）；
 * 提供了但不是合法日期或早于首个稳定版本时返回错误文案。
 */
export function validateAnthropicVersionHeader(value: unknown) {
  const version = String(value ?? '').trim();
  if (!version) return '';
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(version)) {
    return 'anthropic-version 请求头必须是 YYYY-MM-DD 格式';
  }
  if (version < ANTHROPIC_MIN_SUPPORTED_VERSION) {
    return `不受支持的 anthropic-version：${version}`;
  }
  return '';
}

/** 每个网关请求生成 UUID，并写入 request-id / x-request-id 响应头。 */
export function setGatewayRequestId(res: HeaderWriter, requestId: unknown = randomUUID()) {
  const id = String(requestId || randomUUID());
  res.setHeader('request-id', id);
  res.setHeader('x-request-id', id);
  return id;
}

export {};
