/** 资源级 Thinking 策略：三值枚举、界面文案与回读归一。 */
export const AI_THINKING_POLICY_VALUES = ['auto', 'always', 'never'] as const;
export type AiThinkingPolicy = (typeof AI_THINKING_POLICY_VALUES)[number];

export const AI_THINKING_POLICY_LABELS: Record<AiThinkingPolicy, string> = {
  auto: '跟随全局阈值（默认）',
  always: '总是注入 disabled',
  never: '从不注入',
};

export const AI_THINKING_POLICY_HINT = '仅对 Anthropic 上游生效';

/** 仅 always/never 原样保留，其余（缺失、空串、未知值）回退 auto。 */
export function normalizeThinkingPolicy(value: unknown): AiThinkingPolicy {
  return value === 'always' || value === 'never' ? value : 'auto';
}
