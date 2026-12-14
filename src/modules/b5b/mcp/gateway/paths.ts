/*
 * B5b MCP 网关路径解析（纯函数）与端点解析（注入 repo/settings）：
 * 只识别 `/mcp`、`/mcp/s/<单段>`、`/mcp/g/<单段>`；`/mcp/s/subdeck` 与 `/mcp` 等价。
 */
import { isAggregateExpired } from '../../../../shared/aggregate-expiry.js';
import { BUILTIN_SERVER_ID, MCP_SERVER_NAME } from '../constants.js';
import type { McpAggregationRow, McpRepository, McpServerRow } from '../repository.js';

/** 解析后的 `/mcp` 路径（query 已去掉、未解码）。 */
export interface McpPath {
  type: 'resource' | 'aggregation';
  slug: string;
  path: string;
  alias: boolean;
}

/** 资源端点（内置 id=0 行不存在）。 */
export interface ResourceEndpoint {
  type: 'resource';
  id: number;
  slug: string;
  name: string;
  path: string;
  builtin: boolean;
  enabled: boolean;
  directEnabled: boolean;
  row?: McpServerRow | null;
}

/** 聚合端点（row 为 mcp_aggregations 行）。 */
export interface AggregationEndpoint {
  type: 'aggregation';
  id: number;
  slug: string;
  name: string;
  path: string;
  builtin: boolean;
  enabled: boolean;
  directEnabled: boolean;
  row?: McpAggregationRow | null;
}

/** 端点视图（判定顺序与响应码依赖 type/enabled/directEnabled）。 */
export type McpEndpoint = ResourceEndpoint | AggregationEndpoint;

/** 端点解析结果：未知 slug 返回 null 与固定错误码。 */
export interface EndpointResolution {
  endpoint: McpEndpoint | null;
  error?: string;
}

/** 端点解析器入参（组合根注入 repo/settings/clock）。 */
export interface EndpointResolverOptions {
  repo?: McpRepository;
  getBuiltinEnabled?: () => unknown;
  clock?: () => number;
}

export function parseMcpPath(pathname: unknown): McpPath | null {
  const path = String(pathname || '');
  if (path === '/mcp') return { type: 'resource', slug: MCP_SERVER_NAME, path, alias: true };
  const resource = /^\/mcp\/s\/([^/]+)$/.exec(path);
  if (resource) return { type: 'resource', slug: resource[1], path, alias: false };
  const aggregation = /^\/mcp\/g\/([^/]+)$/.exec(path);
  if (aggregation) return { type: 'aggregation', slug: aggregation[1], path, alias: false };
  return null;
}

export function createEndpointResolver({
  repo,
  getBuiltinEnabled = () => true,
  clock = Date.now,
}: EndpointResolverOptions = {}) {
  if (!repo) throw new Error('createEndpointResolver 需要 repo');

  return function resolve(parsed: McpPath | null): EndpointResolution {
    if (!parsed) return { endpoint: null, error: 'endpoint_not_found' };
    if (parsed.type === 'resource' && parsed.slug === MCP_SERVER_NAME) {
      return {
        endpoint: {
          type: 'resource',
          id: BUILTIN_SERVER_ID,
          slug: MCP_SERVER_NAME,
          name: MCP_SERVER_NAME,
          path: parsed.path,
          builtin: true,
          enabled: Boolean(getBuiltinEnabled()),
          directEnabled: true,
        },
      };
    }
    if (parsed.type === 'resource') {
      const row = repo.getResourceBySlug(parsed.slug);
      if (!row) return { endpoint: null, error: 'endpoint_not_found' };
      return {
        endpoint: {
          type: 'resource',
          id: Number(row.id),
          slug: row.slug,
          name: row.name,
          path: parsed.path,
          builtin: false,
          enabled: Boolean(row.enabled) && Boolean(row.direct_enabled),
          directEnabled: Boolean(row.direct_enabled),
          row,
        },
      };
    }
    const row = repo.getAggregationBySlug(parsed.slug);
    if (!row) return { endpoint: null, error: 'endpoint_not_found' };
    return {
      endpoint: {
        type: 'aggregation',
        id: Number(row.id),
        slug: row.slug,
        name: row.name,
        path: parsed.path,
        builtin: false,
        enabled: Boolean(row.enabled) && !isAggregateExpired(row.expires_at, Number(clock())),
        directEnabled: true,
        row,
      },
    };
  };
}

/** 端点解析器类型（handler 注入）。 */
export type EndpointResolver = ReturnType<typeof createEndpointResolver>;

/** 从原始 URL 取 pathname（去 query，不做解码；与旧入口一致）。 */
export function rawPathname(rawUrl: unknown) {
  const text = String(rawUrl ?? '');
  const index = text.indexOf('?');
  return index < 0 ? text : text.slice(0, index);
}
