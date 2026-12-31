/*
 * B5b MCP 虚拟模拟 seam：端点解析、令牌选择与虚拟上下文（Phase 4 批 2，R-04/R-15/R-19）。
 * 只接收端点标识；令牌行只在 b5b 域内使用，不导出哈希/前缀/端点地址/密文。
 */
import { isAggregateExpired } from '../../../../shared/aggregate-expiry.js';
import type { AdminService } from '../admin-service.js';
import type { McpTokenRow } from '../repository.js';
import type { GatewayRequestContext } from './handler.js';
import type { McpEndpoint } from './paths.js';

export const MCP_SIMULATED_METHODS = Object.freeze(['initialize', 'tools/list'] as const);
export const MCP_SIMULATION_MAX_PAGES = 10;
export const MCP_BUILTIN_TARGET_NAME = '内置 MCP 端点';

const SAFE_SLUG = /^[A-Za-z0-9_-]+$/;

export interface McpSimulationInput {
  type: 'builtin' | 'server' | 'aggregation';
  id: number;
}

export interface McpSimulationStepError {
  code: 'rpc_error' | 'cache_cold' | 'internal_error' | 'timeout' | 'format_invalid';
  httpStatus: number;
}

export interface McpSimulationInitialize {
  status: number;
  latencyMs: number;
  ok: boolean;
  protocolVersionOk: boolean;
  error?: McpSimulationStepError;
}

export interface McpSimulationToolsList {
  status: number;
  latencyMs: number;
  ok: boolean;
  toolCount: number;
  truncated: boolean;
  error?: McpSimulationStepError;
}

export interface McpSimulationResult {
  status: 'active' | 'disabled' | 'expired' | 'not_found' | 'invalid';
  name: string;
  path: string;
  credential: 'ok' | 'unavailable' | 'skipped';
  profile: string;
  scopeLimited: boolean;
  initialize?: McpSimulationInitialize;
  toolsList?: McpSimulationToolsList;
}

export type McpSimulationFn = (input: McpSimulationInput) => McpSimulationResult;

export interface ResolvedTarget {
  status: McpSimulationResult['status'];
  name: string;
  path: string;
  endpoint: McpEndpoint | null;
  endpointType: 'resource' | 'aggregation' | null;
  endpointId: number;
}

export function baseResult(target: ResolvedTarget, credential: McpSimulationResult['credential']) {
  return {
    status: target.status,
    name: target.name,
    path: target.path,
    credential,
    profile: '',
    scopeLimited: false,
  } satisfies McpSimulationResult;
}

function resolveBuiltin(admin: AdminService): ResolvedTarget {
  const enabled = Boolean(admin.builtinConfig.getMcpBuiltinEnabled());
  const endpoint: McpEndpoint = {
    type: 'resource',
    id: 0,
    slug: 'subdeck',
    name: 'subdeck',
    path: '/mcp',
    builtin: true,
    enabled,
    directEnabled: true,
  };
  return {
    status: enabled ? 'active' : 'disabled',
    name: MCP_BUILTIN_TARGET_NAME,
    path: '/mcp',
    endpoint,
    endpointType: 'resource',
    endpointId: 0,
  };
}

function resolveServer(admin: AdminService, id: number): ResolvedTarget {
  const row = admin.repo.getResourceRow(id);
  if (!row) return notFoundTarget();
  if (!SAFE_SLUG.test(String(row.slug || ''))) return invalidTarget(row.name);
  const enabled = Number(row.enabled) === 1 && Number(row.direct_enabled) === 1;
  const path = `/mcp/s/${row.slug}`;
  const endpoint: McpEndpoint = {
    type: 'resource',
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    path,
    builtin: false,
    enabled,
    directEnabled: Boolean(row.direct_enabled),
    row,
  };
  return {
    status: enabled ? 'active' : 'disabled',
    name: row.name,
    path,
    endpoint,
    endpointType: 'resource',
    endpointId: Number(row.id),
  };
}

function resolveAggregation(admin: AdminService, id: number, clock: () => number): ResolvedTarget {
  const row = admin.repo.getAggregationRow(id);
  if (!row) return notFoundTarget();
  if (!SAFE_SLUG.test(String(row.slug || ''))) return invalidTarget(row.name);
  const disabled = Number(row.enabled) !== 1;
  const expired = !disabled && isAggregateExpired(row.expires_at, Number(clock()));
  const status = disabled ? 'disabled' : expired ? 'expired' : 'active';
  const path = `/mcp/g/${row.slug}`;
  const endpoint: McpEndpoint = {
    type: 'aggregation',
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    path,
    builtin: false,
    enabled: status === 'active',
    directEnabled: true,
    row,
  };
  return {
    status,
    name: row.name,
    path,
    endpoint,
    endpointType: 'aggregation',
    endpointId: Number(row.id),
  };
}

function notFoundTarget(): ResolvedTarget {
  return {
    status: 'not_found',
    name: '',
    path: '',
    endpoint: null,
    endpointType: null,
    endpointId: 0,
  };
}

function invalidTarget(name: string): ResolvedTarget {
  return {
    status: 'invalid',
    name: String(name || ''),
    path: '',
    endpoint: null,
    endpointType: null,
    endpointId: 0,
  };
}

export function resolveTarget(
  admin: AdminService,
  input: McpSimulationInput,
  clock: () => number,
): ResolvedTarget {
  if (input.type === 'builtin') return resolveBuiltin(admin);
  if (input.type === 'server') return resolveServer(admin, input.id);
  if (input.type === 'aggregation') return resolveAggregation(admin, input.id, clock);
  return invalidTarget('');
}

export function selectActiveToken(
  admin: AdminService,
  endpointType: string,
  endpointId: number,
  clock: () => number,
): McpTokenRow | null {
  const rows = admin.tokens.listRows({ endpointType, endpointId });
  for (const row of rows) {
    if (tokenIsActive(row, clock()) !== true) continue;
    if (String(row.endpoint_type) !== endpointType) continue;
    if (Number(row.endpoint_id) !== endpointId) continue;
    return row;
  }
  return null;
}

function tokenIsActive(row: McpTokenRow, now: number): boolean {
  if (row.revoked_at || Number(row.enabled) === 0) return false;
  if (row.expires_at && new Date(row.expires_at).getTime() <= now) return false;
  return true;
}

function virtualTokenView(row: McpTokenRow): McpTokenRow {
  return {
    id: Number(row.id),
    name: '',
    endpoint_type: String(row.endpoint_type),
    endpoint_id: Number(row.endpoint_id),
    profile: String(row.profile),
    token_hash: '',
    token_prefix: '',
    scopes: null,
    tool_scope: row.tool_scope,
    rate_limit: 0,
    expires_at: null,
    revoked_at: null,
    last_used_at: null,
    enabled: 1,
    created_at: '',
  };
}

export function buildVirtualContext(
  endpoint: McpEndpoint,
  token: McpTokenRow,
): GatewayRequestContext {
  return {
    endpoint,
    token: virtualTokenView(token),
    ip: '',
    userAgent: '',
    requestId: '',
    params: {},
  };
}

export function parseProfile(row: McpTokenRow): string {
  const value = String(row.profile || '');
  return ['readonly', 'builder', 'full', 'admin'].includes(value) ? value : '';
}
