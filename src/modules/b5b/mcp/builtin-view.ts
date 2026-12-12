/* B5b 内置 MCP 视图派生字段（工具/Token/健康），供 builtin-config 复用。 */

/** Token 状态计数（active/expired/revoked）。 */
export interface BuiltinTokenSummary {
  active?: unknown;
  expired?: unknown;
  revoked?: unknown;
}

/** 内置工具统计（由 profiles.builtinToolStats 派生）。 */
export interface BuiltinToolStats {
  available: number;
  exposed: number;
  readonly: number;
  total: number;
}

export function builtinTokenView(items: unknown[], summary: BuiltinTokenSummary) {
  return {
    tokenCount: items.length,
    activeTokenCount: summary.active || 0,
    expiredTokenCount: summary.expired || 0,
    revokedTokenCount: summary.revoked || 0,
  };
}

export function builtinToolView(stats: BuiltinToolStats): { [key: string]: unknown } {
  return {
    toolCount: stats.available,
    effectiveToolCount: stats.available,
    availableToolCount: stats.available,
    exposedToolCount: stats.exposed,
    readonlyToolCount: stats.readonly,
    totalToolCount: stats.total,
  };
}

export function builtinHealthView(enabled: unknown, stats: BuiltinToolStats) {
  return {
    status: enabled ? 'on' : 'unknown',
    lastCheckAt: '',
    lastError: '',
    toolCount: stats.available,
  };
}
