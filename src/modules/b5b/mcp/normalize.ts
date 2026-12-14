/*
 * B5b MCP 输入归一化入口：聚合自身字段校验 + 服务器输入归一化的稳定导出。
 * 服务器输入在 normalize-server.js，低层校验在 normalize-validation.js；
 * 本文件保持原有公开导出名与签名不变。
 */
import { MCP_NAME_MAX } from './constants.js';
import { decodeMcpConfig, emptyConfig } from './config.js';
import { normalizeMcpServerInput } from './normalize-server.js';
import type { McpInputObject } from './normalize-validation.js';
import type { McpAggregationRow } from './repository.js';
import {
  ENV_KEY_RE,
  HEADER_KEY_RE,
  checkStdioCommand,
  crossLayerError,
  isControlFree,
  readBoolean,
  validateStdioCwd,
  validationError,
} from './normalize-validation.js';

/** 聚合字段归一化结果（expiresAt 为跨层原值，由调用方再做有效期校验）。 */
export interface NormalizedAggregationInput {
  name: string;
  description: string;
  enabled: boolean;
  expiresAt: unknown;
}

/** normalize aggregation 自身字段（跨层字段在 schema 层已被 additionalProperties 拒绝）。 */
export function normalizeAggregationInput(
  input: McpInputObject | null,
  existing: McpAggregationRow | null = null,
): NormalizedAggregationInput {
  const source: McpInputObject = input && typeof input === 'object' ? input : {};
  for (const field of [
    'resourceId',
    'resource_id',
    'resourceIds',
    'resource_ids',
    'serverId',
    'server_id',
    'memberId',
    'member_id',
    'memberIds',
    'member_ids',
  ]) {
    if (source[field] !== undefined) throw crossLayerError('aggregation', field);
  }
  const name = String(source.name ?? existing?.name ?? '').trim();
  if (!name || name.length > MCP_NAME_MAX) {
    throw validationError(
      name ? `名称不能超过 ${MCP_NAME_MAX} 个字符` : '名称不能为空',
      'body.name',
      'invalid_config',
    );
  }
  const description = String(source.description ?? existing?.description ?? '')
    .trim()
    .slice(0, 500);
  const enabled = readBoolean(
    source.enabled,
    existing ? Boolean(existing.enabled) : true,
    'enabled',
  );
  return { name, description, enabled, expiresAt: source.expiresAt };
}

export { decodeMcpConfig, emptyConfig };
export { normalizeMcpServerInput };
export { ENV_KEY_RE, HEADER_KEY_RE, checkStdioCommand, isControlFree, validateStdioCwd };
export { validationError, crossLayerError, readBoolean };
