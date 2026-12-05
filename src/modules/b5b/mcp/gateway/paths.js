/*
 * B5b MCP 网关路径解析（纯函数）与端点解析（注入 repo/settings）：
 * 只识别 `/mcp`、`/mcp/s/<单段>`、`/mcp/g/<单段>`；`/mcp/s/subdeck` 与 `/mcp` 等价。
 */
import { isAggregateExpired } from '../../../../shared/aggregate-expiry.js';
import { BUILTIN_SERVER_ID, MCP_SERVER_NAME } from '../constants.js';

export function parseMcpPath(pathname) {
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
} = {}) {
  if (!repo) throw new Error('createEndpointResolver 需要 repo');

  return function resolve(parsed) {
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

/** 从原始 URL 取 pathname（去 query，不做解码；与旧入口一致）。 */
export function rawPathname(rawUrl) {
  const text = String(rawUrl ?? '');
  const index = text.indexOf('?');
  return index < 0 ? text : text.slice(0, index);
}
