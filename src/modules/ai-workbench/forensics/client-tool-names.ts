/*
 * 虚拟客户端模拟器工具名与目标类型（Phase 4 批 2）：5 个路由型只读工具，
 * 与 7 取证 + 3 配置只读同型（工作台前缀精确例外、默认启用、角色可见性为空）。
 */
export const CLIENT_TOOL_NAMES = Object.freeze([
  'simulate_mihomo_client',
  'simulate_tvbox_client',
  'simulate_legado_client',
  'simulate_ai_gateway_client',
  'simulate_mcp_client',
] as const);

export type ClientToolName = (typeof CLIENT_TOOL_NAMES)[number];

export const CLIENT_MCP_TARGET_TYPES = Object.freeze(['builtin', 'server', 'aggregation'] as const);
export type ClientMcpTargetType = (typeof CLIENT_MCP_TARGET_TYPES)[number];

export function isClientToolName(value: unknown): value is ClientToolName {
  return typeof value === 'string' && (CLIENT_TOOL_NAMES as readonly string[]).includes(value);
}

/** 聚合类客户端对应的聚合 kind 与中文名（类别码固定文案与摘要共用）。 */
export const CLIENT_AGGREGATE_KINDS = Object.freeze({
  simulate_mihomo_client: 'profile',
  simulate_tvbox_client: 'tvbox',
  simulate_legado_client: 'book_source',
  simulate_ai_gateway_client: 'ai',
} as const);

export const AGGREGATE_KIND_LABELS: Readonly<Record<string, string>> = Object.freeze({
  profile: '整包配置',
  tvbox: 'TVBox 配置',
  book_source: '书源',
  ai: 'AI 网关',
  substore: '订阅聚合',
});

export const CLIENT_LABELS: Readonly<Record<ClientToolName, string>> = Object.freeze({
  simulate_mihomo_client: 'mihomo',
  simulate_tvbox_client: 'TVBox',
  simulate_legado_client: 'Legado',
  simulate_ai_gateway_client: 'AI 网关',
  simulate_mcp_client: 'MCP',
});
