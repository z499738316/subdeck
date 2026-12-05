/* B5b 内置 MCP 视图派生字段（工具/Token/健康），供 builtin-config 复用。 */

export function builtinTokenView(items, summary) {
  return {
    tokenCount: items.length,
    activeTokenCount: summary.active || 0,
    expiredTokenCount: summary.expired || 0,
    revokedTokenCount: summary.revoked || 0,
  };
}

export function builtinToolView(stats) {
  return {
    toolCount: stats.available,
    effectiveToolCount: stats.available,
    availableToolCount: stats.available,
    exposedToolCount: stats.exposed,
    readonlyToolCount: stats.readonly,
    totalToolCount: stats.total,
  };
}

export function builtinHealthView(enabled, stats) {
  return {
    status: enabled ? 'on' : 'unknown',
    lastCheckAt: '',
    lastError: '',
    toolCount: stats.available,
  };
}
