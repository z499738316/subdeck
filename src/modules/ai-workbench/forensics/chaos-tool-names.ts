/*
 * 混沌自检工具名与场景枚举（Phase 4 批 3，F7）：3 个路由型只读工具，
 * 与 7 取证 + 3 配置只读 + 5 虚拟客户端同型（工作台前缀精确例外、默认启用、角色可见性为空）。
 */
export const CHAOS_TOOL_NAMES = Object.freeze([
  'drill_subscription_fallback',
  'drill_ai_failover',
  'drill_notification_retry',
] as const);

export type ChaosToolName = (typeof CHAOS_TOOL_NAMES)[number];

export function isChaosToolName(value: unknown): value is ChaosToolName {
  return typeof value === 'string' && (CHAOS_TOOL_NAMES as readonly string[]).includes(value);
}

export const CHAOS_SUBSCRIPTION_SCENES = Object.freeze([
  'stale_fallback',
  'cooldown_window',
  'refresh_then_fallback',
  'no_snapshot_error',
  'all_members_disabled',
] as const);
export type ChaosSubscriptionScene = (typeof CHAOS_SUBSCRIPTION_SCENES)[number];

export const CHAOS_AI_SCENES = Object.freeze([
  'upstream_failover',
  'credential_failover',
  'non_retryable_stop',
  'all_candidates_failed',
] as const);
export type ChaosAiScene = (typeof CHAOS_AI_SCENES)[number];

export const CHAOS_NOTIFICATION_SCENES = Object.freeze([
  'retry_then_success',
  'all_attempts_failed',
  'non_retryable_stop',
  'type_difference',
] as const);
export type ChaosNotificationScene = (typeof CHAOS_NOTIFICATION_SCENES)[number];

/** 聚合类型中文名（类别码固定文案模板与摘要共用）。 */
export const CHAOS_KIND_LABELS: Readonly<Record<string, string>> = Object.freeze({
  substore: '订阅聚合',
  ai: 'AI 网关',
});

/** 通知渠道类型封闭枚举与显示名。 */
export const CHAOS_CHANNEL_TYPES = Object.freeze(['webhook', 'email'] as const);
export type ChaosChannelType = (typeof CHAOS_CHANNEL_TYPES)[number];

export const CHAOS_CHANNEL_TYPE_LABELS: Readonly<Record<ChaosChannelType, string>> = Object.freeze({
  webhook: 'Webhook',
  email: '邮件',
});

export function isChaosChannelType(value: unknown): value is ChaosChannelType {
  return typeof value === 'string' && (CHAOS_CHANNEL_TYPES as readonly string[]).includes(value);
}
