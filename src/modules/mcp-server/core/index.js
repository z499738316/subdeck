// 内置 MCP 域公共导出（S6-6b-1）：只做 re-export，由根门面 src/mcp-server.js 转出。
export {
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  MCP_TOOL_CALL_MAX_TIMEOUT_MS,
  MCP_TOOL_CALL_TIMEOUT_MS,
  MCP_TOOLS_PAGE_SIZE,
} from './constants.js';
export {
  BUILTIN_SERVER_ID,
  MCP_PROFILE_DEFS,
  PROFILE_KEYS,
  builtinToolDisabledReason,
  builtinToolStats,
  ensureMcpProfiles,
  getEffectiveTools,
  getToolPrefs,
  listMcpProfiles,
  profileAllows,
  profileExists,
  toolDependencyAvailable,
  toolDependencyStatus,
} from './shared-deps.js';
export { getMcpToolConfigForClient } from './tool-config.js';
export {
  getMcpBuiltinEnabled,
  getPublicBaseUrlSetting,
  resetMcpToolPrefs,
  setMcpBuiltinEnabled,
  updateMcpToolPrefs,
} from './tool-prefs.js';
export {
  builtinMcpServerItem,
  builtinToolDescriptor,
  getBuiltinToolRecord,
  getBuiltinToolState,
} from './builtin-server.js';
