import type { QueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type {
  AggregateDiffResponse,
  AggregateRestoreResponse,
  AggregateVersionDetailResponse,
  AggregateVersionListResponse,
  MCP_AGGREGATION_RESTORE_RESPONSE,
} from '@/lib/contracts/generated';
import { queryKeys } from '@/lib/query-keys';
import type { VersionScope } from './version-model';

export const VERSION_PAGE_SIZE = 20;

export function versionListKey(scope: VersionScope, id: number, page: number) {
  const params = { page, pageSize: VERSION_PAGE_SIZE };
  return scope === 'mcp'
    ? queryKeys.mcpAggregationVersions(id, params)
    : queryKeys.aggregateVersions(id, params);
}

export function versionDetailKey(scope: VersionScope, id: number, versionId: number) {
  return scope === 'mcp'
    ? queryKeys.mcpAggregationVersionDetail(id, versionId)
    : queryKeys.aggregateVersionDetail(id, versionId);
}

export function versionDiffKey(scope: VersionScope, id: number, from: number, to: number) {
  return scope === 'mcp'
    ? queryKeys.mcpAggregationVersionDiff(id, from, to)
    : queryKeys.aggregateVersionDiff(id, from, to);
}

export function versionListPrefix(scope: VersionScope, id: number) {
  return scope === 'mcp' ? queryKeys.mcpAggregationVersions(id) : queryKeys.aggregateVersions(id);
}

export function targetPrefix(scope: VersionScope, id: number) {
  return scope === 'mcp' ? queryKeys.mcpAggregation(id) : queryKeys.aggregate(id);
}

export function collectionPrefix(scope: VersionScope) {
  return scope === 'mcp' ? queryKeys.mcpAggregations : queryKeys.aggregates;
}

export function fetchVersionList(
  scope: VersionScope,
  id: number,
  page: number,
): Promise<AggregateVersionListResponse> {
  const params = { page, pageSize: VERSION_PAGE_SIZE };
  return scope === 'mcp'
    ? api.mcpAggregationVersions(id, params)
    : api.aggregateVersions(id, params);
}

export function fetchVersionDetail(
  scope: VersionScope,
  id: number,
  versionId: number,
): Promise<AggregateVersionDetailResponse> {
  return scope === 'mcp'
    ? api.mcpAggregationVersion(id, versionId)
    : api.aggregateVersion(id, versionId);
}

export function fetchVersionDiff(
  scope: VersionScope,
  id: number,
  from: number,
  to: number,
): Promise<AggregateDiffResponse> {
  return scope === 'mcp'
    ? api.mcpAggregationVersionDiff(id, from, to)
    : api.aggregateVersionDiff(id, from, to);
}

export function restoreVersion(
  scope: VersionScope,
  id: number,
  versionId: number,
  revision: number,
): Promise<AggregateRestoreResponse | MCP_AGGREGATION_RESTORE_RESPONSE> {
  return scope === 'mcp'
    ? api.restoreMcpAggregationVersion(id, versionId, revision)
    : api.restoreAggregateVersion(id, versionId, revision);
}

function revisionOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1
    ? Math.trunc(value)
    : null;
}

export async function fetchTargetRevision(scope: VersionScope, id: number): Promise<number | null> {
  if (scope === 'mcp') {
    const response = await api.mcpAggregation(id);
    return revisionOf(response?.data?.aggregation?.revision);
  }
  const response = await api.aggregate(id);
  return revisionOf(response?.data?.revision);
}

export function restoredRevision(
  scope: VersionScope,
  response: AggregateRestoreResponse | MCP_AGGREGATION_RESTORE_RESPONSE,
): number | null {
  if (scope === 'mcp') {
    const data = (response as MCP_AGGREGATION_RESTORE_RESPONSE | undefined)?.data;
    return revisionOf(data?.aggregation?.revision);
  }
  const data = (response as AggregateRestoreResponse | undefined)?.data;
  return revisionOf(data?.aggregate?.revision);
}

export async function invalidateVersionScope(
  queryClient: QueryClient,
  scope: VersionScope,
  id: number,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: versionListPrefix(scope, id) }),
    queryClient.invalidateQueries({ queryKey: targetPrefix(scope, id) }),
    queryClient.invalidateQueries({ queryKey: collectionPrefix(scope) }),
  ]);
}
