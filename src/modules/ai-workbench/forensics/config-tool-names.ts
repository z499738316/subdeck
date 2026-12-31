/*
 * 配置时光机只读工具名与对象类型（Phase 4 批 1）：时间线 / 版本对比 / 影响分析。
 * 与 7 个取证工具同型（路由型只读、工作台前缀精确例外、默认启用、角色可见性为空）。
 */
export const CONFIG_TOOL_NAMES = Object.freeze([
  'get_config_changes',
  'diff_config_version',
  'analyze_config_impact',
] as const);
export type ConfigToolName = (typeof CONFIG_TOOL_NAMES)[number];

/** 三个配置只读工具 + 7 个取证工具：路由声明 / 执行器 / 角色同步共同使用。 */
export const FORENSICS_AND_CONFIG_TOOL_NAMES: readonly string[] = Object.freeze([
  'diagnose_issue',
  'get_access_errors',
  'get_subscription_checks',
  'get_ai_failure_timeline',
  'get_mcp_check_status',
  'get_object_history',
  'get_status_event',
  ...CONFIG_TOOL_NAMES,
]);

/** 时间线对象过滤类型（订阅用 subscriptionId；PAT 不作为过滤类型）。 */
export const CONFIG_CHANGE_OBJECT_TYPES = Object.freeze([
  'resource',
  'aggregate',
  'subscription',
  'monitor',
  'host',
  'mcp_server',
  'trigger',
  'output',
  'notification_channel',
  'mcp_aggregation',
  'status_event',
  'maintenance_window',
  'settings',
  'plugin',
  'ai_capability',
] as const);
export type ConfigChangeObjectType = (typeof CONFIG_CHANGE_OBJECT_TYPES)[number];

export const CONFIG_VERSION_OBJECT_TYPES = Object.freeze(['resource', 'aggregate'] as const);
export type ConfigVersionObjectType = (typeof CONFIG_VERSION_OBJECT_TYPES)[number];
