import { DATA_DIR } from '../../../infra/paths.js';
import { buildPublicUrl } from '../../../infra/public-url.js';
import { isPrivateIp } from '../../../tvbox.js';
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
} from './config.js';
import { createAggregationCrud } from './aggregation-crud.js';
import { createResourceCrud } from './resource-crud.js';
import {
  getAggregationRow,
  getMcpResourceRow,
  listAggregationServerRows,
  listMcpResourceRows,
} from './rows.js';
import { createMcpConfigExport, createMcpServerNormalize } from './shared-deps.js';

/*
 * MCP normalize/export deps 装配与 CRUD 工厂包装（S6-6b-2 自 src/mcp.js 移出）。
 *
 * 归一化域（S4-18）与导出域（S4-18）在同域 mcp-server/ 私有目录，经
 * mcp-server/service.js（p5 跨模块唯一入口）引用；共享项（decodeMcpConfig、
 * MCP_* 公共常量、isPrivateIp、DATA_DIR）留本域单主，经冻结 deps 注入。
 * 公共签名与 arity 与 base 一致：normalizeMcpServerInput (input, existing=null,
 * options={}) arity=1；exportMcpConfig(options={}) arity=0。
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
