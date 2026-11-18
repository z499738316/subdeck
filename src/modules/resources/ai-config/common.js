/*
 * AI 模型配置归一化公共常量与校验工具（S4-4 从 src/resources.js 搬移）。
 * src/resources.js 以同名再导出 AI_PROTOCOLS / AI_MAX_KEY_LENGTH / AI_THINKING_POLICIES。
 */

export const AI_PROTOCOLS = ['anthropic', 'openai'];
export const AI_MAX_KEY_LENGTH = 4096;
/*
 * 每个 AI 模型资源的 thinking 注入策略：
 * - auto（默认）：跟随全局阈值（env AI_THINKING_MODE / AI_THINKING_MIN_MAX_TOKENS）；
 * - always：总是给未显式提供 thinking 的请求注入 {type:"disabled"}（把思考关掉）；
 * - never：从不注入（上游拒绝 thinking.disabled、或依赖思考流的模型）。
 */
export const AI_THINKING_POLICIES = ['auto', 'always', 'never'];

/* AI 模型计费（1.26.0）：价格单位元 / 百万 tokens，倍率为无单位系数。 */
export const AI_PRICE_MAX = 1_000_000;
export const AI_PRICE_MAX_DECIMALS = 6;
export const AI_MULTIPLIER_MAX = 100;
export const AI_MULTIPLIER_MAX_DECIMALS = 4;
export const AI_UNIT_SIZE_MAX = 1_000_000_000;
export const AI_UNIT_SIZE_MAX_DECIMALS = 0;

export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
