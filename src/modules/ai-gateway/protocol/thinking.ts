/*
 * Anthropic thinking 兼容注入（B5a 可注入版本）。
 *
 * 阈值/模式/覆盖来自 settings（3.0 settingsService 或旧 settings 门面），
 * 由调用方注入 readThinking()；本文件不 import 任何 settings/db 模块。
 */

/** 低于这个 max_tokens 就补 thinking.disabled，避免思考耗光预算后返回空内容。 */
const DEFAULT_MIN_MAX_TOKENS = 1024;

/** settings 注入的 thinking 配置视图；字段来自动态配置，读取方自行收窄。 */
interface ThinkingConfigView {
  override?: unknown;
  mode?: unknown;
  minMaxTokens?: unknown;
}

interface NormalizedThinkingConfig {
  override: string;
  mode: string;
  minMaxTokens: number;
}

interface ToolChoiceView {
  type?: unknown;
}

/** 上游请求体里本函数读取的字段（其余字段原样保留）。 */
interface ThinkingBodyView {
  max_tokens?: unknown;
  tool_choice?: ToolChoiceView | null;
  thinking?: unknown;
}

interface ThinkingAiView {
  protocol?: unknown;
  thinkingPolicy?: unknown;
}

interface ClientBodyView {
  thinking?: unknown;
}

function hasForcedToolChoice(body: ThinkingBodyView | null | undefined) {
  const choice = body?.tool_choice;
  return (
    !!choice && typeof choice === 'object' && (choice.type === 'any' || choice.type === 'tool')
  );
}

function normalizeThinkingConfig(value: unknown): NormalizedThinkingConfig {
  // 边界：settings 注入值；非对象按空配置处理（与 base 相同）。
  const config = value && typeof value === 'object' ? (value as ThinkingConfigView) : {};
  const override =
    typeof config.override === 'string' && ['always', 'never', 'none'].includes(config.override)
      ? config.override
      : 'none';
  const mode = config.mode === 'passthrough' ? 'passthrough' : 'off';
  const rawMin = Number(config.minMaxTokens);
  const minMaxTokens =
    Number.isSafeInteger(rawMin) && rawMin >= 0 ? rawMin : DEFAULT_MIN_MAX_TOKENS;
  return { override, mode, minMaxTokens };
}

/**
 * 按优先级决定是否给 Anthropic 上游补 thinking.disabled：
 * 全局覆盖 > 资源 thinkingPolicy > 设置页模式/阈值 > 代码默认。
 * 客户端显式 thinking 永不覆盖；返回新对象表示发生了注入（引用相等用于重试判定）。
 */
export function withDefaultThinkingDisabled(
  upstreamBody: ThinkingBodyView,
  ai: ThinkingAiView | null | undefined,
  inbound: unknown,
  clientBody: ClientBodyView | null | undefined,
  upstreamWire: unknown = ai?.protocol,
  readThinking: (() => unknown) | null = null,
) {
  if (upstreamWire !== 'anthropic') return upstreamBody;
  if (
    inbound === 'anthropic' &&
    clientBody &&
    typeof clientBody === 'object' &&
    clientBody.thinking != null
  ) {
    return upstreamBody;
  }
  const config = normalizeThinkingConfig(
    typeof readThinking === 'function' ? readThinking() : null,
  );
  if (config.override === 'always') {
    return { ...upstreamBody, thinking: { type: 'disabled' } };
  }
  if (config.override === 'never') return upstreamBody;

  const policy = ai?.thinkingPolicy || 'auto';
  if (policy === 'never') return upstreamBody;
  if (policy === 'always') {
    return { ...upstreamBody, thinking: { type: 'disabled' } };
  }
  if (config.mode === 'passthrough') return upstreamBody;
  if (config.minMaxTokens === 0) return upstreamBody;
  const maxTokens = upstreamBody?.max_tokens;
  if (
    typeof maxTokens === 'number' &&
    Number.isInteger(maxTokens) &&
    maxTokens >= config.minMaxTokens &&
    !hasForcedToolChoice(upstreamBody)
  ) {
    return upstreamBody;
  }
  return { ...upstreamBody, thinking: { type: 'disabled' } };
}
