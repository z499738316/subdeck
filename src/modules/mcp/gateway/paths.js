import { resolveClientIp } from '../../../infra/client-ip.js';
import { BUILTIN_SERVER_ID, getMcpBuiltinEnabled } from '../../../mcp-server.js';
import { getAggregationBySlug, getMcpResourceBySlug } from '../../../mcp.js';
import { isAggregateExpired } from '../../../shared/aggregate-expiry.js';

export function clientIp(req) {
  return resolveClientIp(req);
}

export function parseMcpPath(pathname) {
  const path = String(pathname || '');
  if (path === '/mcp') return { type: 'resource', slug: 'subdeck', path, alias: true };
  const resource = /^\/mcp\/s\/([^/]+)$/.exec(path);
  if (resource) return { type: 'resource', slug: resource[1], path, alias: false };
  const aggregation = /^\/mcp\/g\/([^/]+)$/.exec(path);
  if (aggregation) return { type: 'aggregation', slug: aggregation[1], path, alias: false };
  return null;
}

export function resolveMcpEndpoint(parsed) {
  if (!parsed) return { endpoint: null, error: 'endpoint_not_found' };
  if (parsed.type === 'resource' && parsed.slug === 'subdeck') {
    return {
      endpoint: {
        type: 'resource',
        id: BUILTIN_SERVER_ID,
        slug: 'subdeck',
        name: 'subdeck',
        path: parsed.path,
        builtin: true,
        enabled: getMcpBuiltinEnabled(),
        directEnabled: true,
      },
    };
  }
  if (parsed.type === 'resource') {
    const row = getMcpResourceBySlug(parsed.slug);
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
  const row = getAggregationBySlug(parsed.slug);
  if (!row) return { endpoint: null, error: 'endpoint_not_found' };
  return {
    endpoint: {
      type: 'aggregation',
      id: Number(row.id),
      slug: row.slug,
      name: row.name,
      path: parsed.path,
      builtin: false,
      // 到期与手动停用完全一致：走既有 403 endpoint_disabled（06 裁决 1）。
      enabled: Boolean(row.enabled) && !isAggregateExpired(row.expires_at),
      directEnabled: true,
      row,
    },
  };
}
