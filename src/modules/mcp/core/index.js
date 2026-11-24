/*
 * MCP 域私有入口（S6-6b-2）：公共导出 62 项与 base src/mcp.js 名称/typeof/arity
 * 完全一致；根门面只做本文件 re-export。常量/行查询/序列化/缓存/工具开关沿用
 * core/ 既有文件（S6-3），normalize/export deps 与 CRUD 工厂包装在 ./wiring.js。
 */
export {
  MCP_ARG_MAX,
  MCP_ARGS_MAX,
  MCP_ARGS_TOTAL_MAX,
  MCP_CACHE_BUDGET_MS,
  MCP_CACHE_TTL_MS,
  MCP_COMMAND_MAX,
  MCP_ENV_MAX,
  MCP_EXPORT_FORMATS,
  MCP_HEADER_MAX,
  MCP_NAME_MAX,
  MCP_TIMEOUT_DEFAULT,
  MCP_TIMEOUT_MAX,
  MCP_TIMEOUT_MIN,
  MCP_TRANSPORTS,
  MCP_URL_MAX,
  MCP_VALUE_MAX,
  decodeMcpConfig,
  upstreamRow,
} from './config.js';
export {
  aggregationSlugExists,
  getAggregationBySlug,
  getAggregationRow,
  getAggregationServerBySlug,
  getAggregationServerRow,
  getMcpResourceBySlug,
  getMcpResourceRow,
  listAggregationRows,
  listAggregationServerRows,
  listMcpResourceRows,
  resourceSlugExists,
} from './rows.js';
export {
  getMcpAggregation,
  getMcpResource,
  listMcpAggregations,
  listMcpResources,
  serializeAggregation,
  serializeAggregationMember,
  serializeMcpResource,
} from './serialize.js';
export {
  deleteToolCache,
  ensureAggregationServerTools,
  ensureResourceTools,
  getToolCache,
  isToolCacheStale,
  refreshAggregationServerTools,
  refreshResourceTools,
  saveToolCache,
} from './cache.js';
export {
  getAggregationToolsConfig,
  getResourceToolsConfig,
  saveAggregationToolPrefs,
  saveResourceToolPrefs,
} from './prefs.js';
export { validateMcpSlug } from '../mcp-slugs.js';
export {
  assertAggregationExists,
  createAggregationServer,
  createMcpAggregation,
  createMcpServer,
  deleteAggregationServer,
  deleteMcpAggregation,
  deleteMcpServer,
  exportMcpConfig,
  normalizeAggregationInput,
  normalizeMcpServerInput,
  updateAggregationServer,
  updateMcpAggregation,
  updateMcpServer,
} from './wiring.js';
