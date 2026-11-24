/*
 * MCP server Profile/工具开关/风险标注私有目录桥（S6-6b-1）。
 * 只做 import/re-export，不含领域逻辑；同时是 src/modules/mcp-server/profiles/ 的唯一 owner。
 */
export {
  AI_TOOL_REGISTRY,
  BUILTIN_SERVER_ID,
  CATEGORY_PREF_PREFIX,
  MCP_PROFILE_DEFS,
  PROFILE_KEYS,
  TOOL_RISK_LEVELS,
  TOOL_RISK_NOTES,
  builtinToolDisabledReason,
  builtinToolStats,
  ensureMcpProfiles,
  getCategoryPrefs,
  getEffectiveTools,
  getToolPrefs,
  isToolEnabled,
  lastToolUseMap,
  listMcpProfiles,
  nowIso,
  profileAllows,
  profileExists,
  profileToolNames,
  toolDefaultEnabled,
  toolDependencyAvailable,
  toolDependencyStatus,
  toolPermission,
} from '../profiles/profiles.js';
