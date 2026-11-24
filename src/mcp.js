/**
 * MCP 资源层 / 聚合层配置与健康检查。
 *
 * - 资源层：每个外部 MCP 有全局唯一 slug 与 `/mcp/s/<slug>` 直连；
 *   内置 subdeck 为虚拟 id=0，不落 mcp_servers。
 * - 聚合层：聚合内自建 MCP，slug 仅在聚合内唯一，工具名 `<slug>__<tool>`。
 * - 两层完全独立；配置整体 AES-GCM 加密，列表只暴露键名与数量。
 *
 * S6-3：normalize/export 之外的实现域已移至 src/modules/mcp/core/（私有，owner=本文件）；
 * 本文件保留公共常量 re-export、normalize/export deps 组装、CRUD 工厂组装与 62 个公共导出。
 */
import {
  MCP_ARG_MAX,
  MCP_ARGS_MAX,
  MCP_ARGS_TOTAL_MAX,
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
} from './modules/mcp/core/config.js';
import {
  getAggregationRow,
  getMcpResourceRow,
  listAggregationServerRows,
  listMcpResourceRows,
} from './modules/mcp/core/rows.js';
import { createResourceCrud } from './modules/mcp/core/resource-crud.js';
import { createAggregationCrud } from './modules/mcp/core/aggregation-crud.js';
import { createMcpServerNormalize } from './modules/mcp-server/normalize/index.js';
import { createMcpConfigExport } from './modules/mcp-server/export/index.js';
import { DATA_DIR } from './infra/paths.js';
import { buildPublicUrl } from './infra/public-url.js';
import { isPrivateIp } from './tvbox.js';

export {
  MCP_TRANSPORTS,
  MCP_EXPORT_FORMATS,
  MCP_NAME_MAX,
  MCP_COMMAND_MAX,
  MCP_ARGS_MAX,
  MCP_ARGS_TOTAL_MAX,
  MCP_ARG_MAX,
  MCP_URL_MAX,
  MCP_ENV_MAX,
  MCP_HEADER_MAX,
  MCP_VALUE_MAX,
  MCP_TIMEOUT_DEFAULT,
  MCP_TIMEOUT_MIN,
  MCP_TIMEOUT_MAX,
  MCP_CACHE_TTL_MS,
  MCP_CACHE_BUDGET_MS,
  decodeMcpConfig,
  upstreamRow,
} from './modules/mcp/core/config.js';
export {
  resourceSlugExists,
  aggregationSlugExists,
  listMcpResourceRows,
  getMcpResourceRow,
  getMcpResourceBySlug,
  listAggregationRows,
  getAggregationRow,
  getAggregationBySlug,
  listAggregationServerRows,
  getAggregationServerRow,
  getAggregationServerBySlug,
} from './modules/mcp/core/rows.js';
export {
  serializeMcpResource,
  listMcpResources,
  getMcpResource,
  serializeAggregationMember,
  serializeAggregation,
  listMcpAggregations,
  getMcpAggregation,
} from './modules/mcp/core/serialize.js';
export {
  getToolCache,
  saveToolCache,
  deleteToolCache,
  isToolCacheStale,
  refreshResourceTools,
  refreshAggregationServerTools,
  ensureResourceTools,
  ensureAggregationServerTools,
} from './modules/mcp/core/cache.js';
export {
  getResourceToolsConfig,
  saveResourceToolPrefs,
  getAggregationToolsConfig,
  saveAggregationToolPrefs,
} from './modules/mcp/core/prefs.js';
export { validateMcpSlug } from './modules/mcp/mcp-slugs.js';

/* --------------------------- 输入校验 --------------------------- */
/*
 * 归一化域（S4-18 移至 src/modules/mcp-server/normalize/）：normalizePairs、
 * checkStdioCommand、validateStdioCwd、validateUpstreamUrl、normalizeMcpServerInput
 * 及 ENV_KEY_RE 等私有项按原顺序分段归位；共享项（decodeMcpConfig、MCP_* 公共
 * 常量、isPrivateIp、DATA_DIR）留根单主，经冻结 deps 注入，目录不反向 import
 * 本门面。公共签名保持 (input, existing = null, options = {})，arity=1。
 */
const MCP_NORMALIZE_DEPS = Object.freeze({
  decodeMcpConfig,
  MCP_TRANSPORTS,
  MCP_NAME_MAX,
  MCP_COMMAND_MAX,
  MCP_ARGS_MAX,
  MCP_ARGS_TOTAL_MAX,
  MCP_ARG_MAX,
  MCP_URL_MAX,
  MCP_ENV_MAX,
  MCP_HEADER_MAX,
  MCP_VALUE_MAX,
  MCP_TIMEOUT_DEFAULT,
  MCP_TIMEOUT_MIN,
  MCP_TIMEOUT_MAX,
  isPrivateIp,
  DATA_DIR,
});
const { normalizeMcpServerInput: normalizeMcpServerInputImpl } =
  createMcpServerNormalize(MCP_NORMALIZE_DEPS);

export function normalizeMcpServerInput(input, existing = null, options = {}) {
  return normalizeMcpServerInputImpl(input, existing, options);
}

/* ----------------------------- 资源/聚合 CRUD 工厂 ----------------------------- */

const {
  createMcpServer: createMcpServerImpl,
  updateMcpServer: updateMcpServerImpl,
  deleteMcpServer: deleteMcpServerImpl,
} = createResourceCrud({ normalizeMcpServerInput });

export function createMcpServer(input) {
  return createMcpServerImpl(input);
}

export function updateMcpServer(id, input) {
  return updateMcpServerImpl(id, input);
}

export function deleteMcpServer(id) {
  return deleteMcpServerImpl(id);
}

const {
  normalizeAggregationInput: normalizeAggregationInputImpl,
  createMcpAggregation: createMcpAggregationImpl,
  updateMcpAggregation: updateMcpAggregationImpl,
  deleteMcpAggregation: deleteMcpAggregationImpl,
  assertAggregationExists: assertAggregationExistsImpl,
  createAggregationServer: createAggregationServerImpl,
  updateAggregationServer: updateAggregationServerImpl,
  deleteAggregationServer: deleteAggregationServerImpl,
} = createAggregationCrud({ normalizeMcpServerInput });

export function normalizeAggregationInput(input, existing = null) {
  return normalizeAggregationInputImpl(input, existing);
}

export function createMcpAggregation(input) {
  return createMcpAggregationImpl(input);
}

export function updateMcpAggregation(id, input) {
  return updateMcpAggregationImpl(id, input);
}

export function deleteMcpAggregation(id, { confirm } = {}) {
  return deleteMcpAggregationImpl(id, { confirm });
}

export function assertAggregationExists(id) {
  return assertAggregationExistsImpl(id);
}

export function createAggregationServer(aggregationId, input) {
  return createAggregationServerImpl(aggregationId, input);
}

export function updateAggregationServer(aggregationId, serverId, input) {
  return updateAggregationServerImpl(aggregationId, serverId, input);
}

export function deleteAggregationServer(aggregationId, serverId) {
  return deleteAggregationServerImpl(aggregationId, serverId);
}

/* -------------------------------- 导出 -------------------------------- */
/*
 * 导出域（S4-18 移至 src/modules/mcp-server/export/）：gatewayExportEntry、
 * placeholderToken、placeholderName、buildUpstreamExportEntry、exportMcpConfig
 * 整域搬迁；decodeMcpConfig、buildPublicUrl、DB 行查询与 MCP_EXPORT_FORMATS
 * 留根单主（S6-3 起来自 core/config.js 与 core/rows.js）、经冻结 deps 注入。
 * 公共签名保持 exportMcpConfig({...} = {})，arity=0。
 */
const MCP_EXPORT_DEPS = Object.freeze({
  decodeMcpConfig,
  buildPublicUrl,
  getAggregationRow,
  listAggregationServerRows,
  getMcpResourceRow,
  listMcpResourceRows,
  MCP_EXPORT_FORMATS,
});
const { exportMcpConfig: exportMcpConfigImpl } = createMcpConfigExport(MCP_EXPORT_DEPS);

export function exportMcpConfig(options = {}) {
  return exportMcpConfigImpl(options);
}
