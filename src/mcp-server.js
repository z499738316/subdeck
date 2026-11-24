/**
 * 内置 MCP 门面（S6-6b-1）：实现归位 src/modules/mcp-server/core/，Profile/工具开关
 * 私有目录 owner 改为 core/shared-deps.js。本文件只做 re-export；版本位点随常量迁入
 * core/constants.js（scripts/release.mjs 与相关测试同步路径）。
 */
export {
  BUILTIN_SERVER_ID,
  MCP_PROFILE_DEFS,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  MCP_TOOLS_PAGE_SIZE,
  MCP_TOOL_CALL_MAX_TIMEOUT_MS,
  MCP_TOOL_CALL_TIMEOUT_MS,
  PROFILE_KEYS,
  builtinMcpServerItem,
  builtinToolDescriptor,
  builtinToolDisabledReason,
  builtinToolStats,
  ensureMcpProfiles,
  getBuiltinToolRecord,
  getBuiltinToolState,
  getEffectiveTools,
  getMcpBuiltinEnabled,
  getMcpToolConfigForClient,
  getPublicBaseUrlSetting,
  getToolPrefs,
  listMcpProfiles,
  profileAllows,
  profileExists,
  resetMcpToolPrefs,
  setMcpBuiltinEnabled,
  toolDependencyAvailable,
  toolDependencyStatus,
  updateMcpToolPrefs,
} from './modules/mcp-server/core/index.js';
