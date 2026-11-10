import { randomUUID } from 'node:crypto';
import {
  readAiThinkingMinMaxTokens,
  readAiThinkingMode,
  readAiThinkingOverride,
} from '../../../settings.js';
import { MAX_ANTHROPIC_TOKENS } from '../constants.js';

/**
 * Anthropic 上游的 thinking 兼容策略，按优先级从高到低解析：
 *
 * 1. 全局紧急覆盖（settings 表 ai_thinking_override，运行时可翻、立即生效）：
 *    always 一律注入 {type:"disabled"}，never 一律不注入，none 不覆盖；
 * 2. 每个模型资源的 ai.thinkingPolicy：always / never / auto（默认，跟随下层设置）；
 * 3. 设置页的模式与预算阈值（settings 表 ai_thinking_mode / ai_thinking_min_max_tokens）；
 * 4. 容器 env：AI_THINKING_MODE=passthrough 或 AI_THINKING_MIN_MAX_TOKENS=0 从不注入；
 * 5. 代码默认（off / 阈值 1024）。
 *
 * 3-5 层由 settings.js 的 readAiThinkingMode() / readAiThinkingMinMaxTokens() 逐级回落，
 * 都是直读 DB / env、无缓存，保存后对下一个请求立即生效。
 * 任何一级都不覆盖客户端的显式 thinking；OpenAI 上游永不注入。
 *
 * auto（阈值）语义：客户端没有显式提供 thinking 时，只在「思考可能有害」的情况下补
 * {type:"disabled"}——预算过小（思考会把 max_tokens 耗光，只剩一个被截断的
 * thinking 块、没有正文和 tool_use）或强制工具选择（部分思考模型不接受
 * tool_choice:any/tool 与 thinking 并存）。预算足够大且是 auto/未指定工具选择时
 * 不注入，保留上游默认行为，客户端才能看到思考流。
 * 阈值设为 0 是显式的「从不注入」开关，消息与 count_tokens 两条路径都遵守，
 * 等价于 passthrough 的效果；passthrough：完全不干预（上游不接受 disabled 时的逃生开关）。
 */
function thinkingMode() {
  // DB 设置 > env AI_THINKING_MODE > 'off'；非法值在 settings.js 里逐级回落。
  return readAiThinkingMode() === 'passthrough' ? 'passthrough' : 'off';
}

/** 低于这个 max_tokens 就补 thinking.disabled，避免思考耗光预算后返回空内容。 */
function thinkingMinMaxTokens() {
  // DB 设置 > env AI_THINKING_MIN_MAX_TOKENS > 默认 1024。只接受非负整数字面量
  // （允许首尾空白）；空值、小数、负数、超出安全整数范围的值一律回落下一层，
  // 保证解析失败时倒向「更保守地注入」而不是意外关闭注入。
  return readAiThinkingMinMaxTokens();
}

function hasForcedToolChoice(body) {
  const choice = body?.tool_choice;
  return (
    !!choice && typeof choice === 'object' && (choice.type === 'any' || choice.type === 'tool')
  );
}

export function withDefaultThinkingDisabled(
  upstreamBody,
  ai,
  inbound,
  clientBody,
  upstreamWire = ai?.protocol,
) {
  if (upstreamWire !== 'anthropic') return upstreamBody;
  // 客户端显式开启（或关闭）thinking 时保持原样；任何策略都不覆盖客户端的显式意图。
  if (
    inbound === 'anthropic' &&
    clientBody &&
    typeof clientBody === 'object' &&
    clientBody.thinking != null
  ) {
    return upstreamBody;
  }
  /*
   * 优先级从高到低：全局 DB 紧急覆盖 > 每个资源的策略 > 设置页的模式/阈值（DB）>
   * env（passthrough / 阈值）> 代码默认（off / 1024）。DB 各层都存 settings 表、
   * 运行时可翻、立即生效，是生产环境够不到 env 逃生开关时的保底机制。注入时返回
   * 新对象、不注入时返回原对象，调用点用引用相等判定是否触发「去字段重试」，
   * 这里不能多做一次浅拷贝。
   */
  const override = readAiThinkingOverride();
  if (override === 'always') {
    return { ...upstreamBody, thinking: { type: 'disabled' } };
  }
  if (override === 'never') return upstreamBody;

  const policy = ai?.thinkingPolicy || 'auto';
  if (policy === 'never') return upstreamBody;
  if (policy === 'always') {
    return { ...upstreamBody, thinking: { type: 'disabled' } };
  }

  // auto：跟随设置页/env 的模式与阈值（DB > env > 默认），与既有行为一致。
  if (thinkingMode() === 'passthrough') return upstreamBody;
  const minMaxTokens = thinkingMinMaxTokens();
  // 阈值 0 是「从不注入」：count_tokens 也必须遵守。否则对拒绝 thinking.disabled 的
  // 上游（Claude 5.x 等），每次 count_tokens 都要白付一次 400 + 静默重试往返；而
  // count_tokens 的 400 不进负缓存（只认 404/405/501/超时），Claude Code 又高频调用，
  // 延迟会翻倍。若上游 400 文案不含 "thinking"，重试还不触发，会永远静默回退本地估算。
  if (minMaxTokens === 0) return upstreamBody;
  // count_tokens 会在转发前删掉 max_tokens，这里拿不到整数预算，保持原有注入行为。
  const maxTokens = upstreamBody?.max_tokens;
  if (
    Number.isInteger(maxTokens) &&
    maxTokens >= minMaxTokens &&
    !hasForcedToolChoice(upstreamBody)
  ) {
    return upstreamBody;
  }
  return { ...upstreamBody, thinking: { type: 'disabled' } };
}

// Anthropic 当前的 thinking 类型：旧模型的 enabled/disabled、4.6+ 的 adaptive，
// 以及 Sonnet 5.5 的 between_tools。网关只做结构校验，具体模型支持哪些类型交给上游判断。
const THINKING_TYPES = new Set(['enabled', 'disabled', 'adaptive', 'between_tools']);

function validateThinking(body, { requireMaxTokens }) {
  if (body.thinking === undefined || body.thinking === null) return null;
  const thinking = body.thinking;
  if (!thinking || typeof thinking !== 'object' || Array.isArray(thinking)) {
    return 'thinking 必须是对象';
  }
  if (typeof thinking.type !== 'string' || !THINKING_TYPES.has(thinking.type)) {
    return 'thinking.type 只能是 enabled、disabled、adaptive 或 between_tools';
  }
  // 只有旧式手工预算需要校验；adaptive / between_tools 的深度由 output_config.effort 控制。
  if (thinking.type !== 'enabled') return null;
  if (!Number.isInteger(thinking.budget_tokens) || thinking.budget_tokens < 1) {
    return 'thinking.budget_tokens 必须是正整数';
  }
  if (
    requireMaxTokens &&
    Number.isInteger(body.max_tokens) &&
    thinking.budget_tokens >= body.max_tokens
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
export function validateAnthropicMessagesBody(body, { requireMaxTokens = true } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return '请求体必须是 JSON 对象';
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return '请求体必须包含非空的 messages 数组';
  }
  if (typeof body.model !== 'string' || !body.model.trim()) {
    return 'model 必须是非空字符串';
  }
  for (const [index, message] of body.messages.entries()) {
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
    const maxTokens = body.max_tokens;
    if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > MAX_ANTHROPIC_TOKENS) {
      return `max_tokens 必须是 1 到 ${MAX_ANTHROPIC_TOKENS} 之间的整数`;
    }
  }
  return validateThinking(body, { requireMaxTokens });
}

/** 收集客户端提供的全部网关凭证；任意一个匹配聚合访问密钥即可通过。 */
export function collectGatewayTokens(headers = {}, queryToken = '') {
  const tokens = [];
  const add = (value) => {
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
export function validateAnthropicVersionHeader(value) {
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
export function setGatewayRequestId(res, requestId = randomUUID()) {
  const id = String(requestId || randomUUID());
  res.setHeader('request-id', id);
  res.setHeader('x-request-id', id);
  return id;
}

export {
  THINKING_TYPES,
  hasForcedToolChoice,
  thinkingMinMaxTokens,
  thinkingMode,
  validateThinking,
};
