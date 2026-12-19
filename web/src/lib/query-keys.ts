import type { QueryClient } from '@tanstack/react-query';

type KeyParams = Record<string, unknown> | undefined;

/** 参数规范化：排序键、丢弃 undefined/null/空串，保证同一筛选只有一份 key。 */
function normalize(params?: KeyParams): string {
  if (!params) return '';
  const entries = Object.entries(params).filter(
    ([, value]) => value !== undefined && value !== null && value !== '',
  );
  entries.sort(([left], [right]) => left.localeCompare(right));
  return JSON.stringify(Object.fromEntries(entries));
}

function withParams(base: readonly unknown[], params?: KeyParams): readonly unknown[] {
  const text = normalize(params);
  return text ? [...base, text] : base;
}

export const queryKeys = {
  me: ['me'] as const,
  settings: ['settings'] as const,
  engineOverview: ['settings', 'engine-overview'] as const,
  accessTokens: ['settings', 'access-tokens'] as const,
  backupAuto: ['settings', 'backup-auto'] as const,
  backupAutoStatus: ['settings', 'backup-auto', 'status'] as const,

  extensionsPlugins: ['extensions', 'plugins'] as const,
  extensionsPlugin: (id: string) => ['extensions', 'plugin', String(id)] as const,
  extensionsPluginConfig: (id: string) => ['extensions', 'plugin', String(id), 'config'] as const,
  extensionsPluginLogs: (id: string, params?: KeyParams) =>
    withParams(['extensions', 'plugin', String(id), 'logs'], params),

  pluginsList: ['plugins', 'list'] as const,
  plugin: (id: string) => ['plugins', 'detail', String(id)] as const,
  pluginExample: ['plugins', 'example-official'] as const,

  resources: ['resources'] as const,
  resourceList: (params?: KeyParams) => withParams(['resources', 'list'], params),
  resource: (id: number | string) => ['resources', 'detail', String(id)] as const,
  resourceVersions: (id: number | string, params?: number | KeyParams) =>
    [
      'resources',
      'versions',
      String(id),
      normalize(typeof params === 'number' ? { page: params } : params),
    ] as const,
  resourceVersionDiff: (id: number | string, from: number, to: number) =>
    ['resources', 'versions', String(id), 'diff', from, to] as const,
  resourceAvailability: (id: number | string, params?: KeyParams) =>
    withParams(['resources', 'availability', String(id)], params),
  resourceUpstreamKeys: (id: number | string) =>
    ['resources', 'upstream-keys', String(id)] as const,
  validation: (params?: KeyParams) => withParams(['resources', 'validation'], params),
  ruleFormatPreview: (params?: KeyParams) => withParams(['resources', 'rule-format'], params),

  aggregates: ['aggregates'] as const,
  aggregatesList: (params?: KeyParams) => withParams(['aggregates', 'list'], params),
  aggregate: (id: number | string) => ['aggregates', 'detail', String(id)] as const,
  aggregateProfilePreview: (id: number | string) =>
    ['aggregates', 'detail', String(id), 'profile-preview'] as const,
  aggregateVersions: (id: number | string, params?: number | KeyParams) =>
    withParams(
      ['aggregates', 'versions', String(id), 'list'],
      typeof params === 'number' ? { page: params } : params,
    ),
  aggregateVersionDetail: (id: number | string, versionId: number | string) =>
    ['aggregates', 'versions', String(id), 'detail', String(versionId)] as const,
  aggregateVersionDiff: (id: number | string, from?: number, to?: number) =>
    ['aggregates', 'versions', String(id), 'diff', from ?? 0, to ?? 0] as const,
  mcpAggregationVersions: (id: number | string, params?: KeyParams) =>
    withParams(['mcp', 'aggregations', String(id), 'versions', 'list'], params),
  mcpAggregationVersionDetail: (id: number | string, versionId: number | string) =>
    ['mcp', 'aggregations', String(id), 'versions', 'detail', String(versionId)] as const,
  mcpAggregationVersionDiff: (id: number | string, from?: number, to?: number) =>
    ['mcp', 'aggregations', String(id), 'versions', 'diff', from ?? 0, to ?? 0] as const,

  subscriptions: ['subscriptions'] as const,
  subscription: (id: string) => ['subscriptions', 'detail', id] as const,
  subscriptionsOverview: ['subscriptions', 'overview'] as const,
  subscriptionChecks: ['subscriptions', 'checks'] as const,
  subscriptionChecksList: (params?: KeyParams) =>
    withParams(['subscriptions', 'checks', 'list'], params),

  checkRuns: (params?: KeyParams) => withParams(['check-runs', 'list'], params),
  checkRun: (id: string) => ['check-runs', 'detail', id] as const,
  tvboxCheckSummary: ['tvbox-checks', 'summary'] as const,
  tvboxCheckRuns: ['check-runs', 'list', 'tvbox'] as const,
  tvboxCheckRunsList: (params?: KeyParams) => withParams(['check-runs', 'list', 'tvbox'], params),
  bookSourceChecks: (params?: KeyParams) => withParams(['book-source-checks', 'list'], params),
  bookSourceDetail: (hash: string) => ['book-source-checks', 'detail', hash] as const,
  bookSourceEstimate: (params?: KeyParams) =>
    withParams(['book-source-checks', 'estimate'], params),
  bookSourceRuns: ['check-runs', 'list', 'book-source'] as const,
  bookSourceRunsList: (params?: KeyParams) =>
    withParams(['check-runs', 'list', 'book-source'], params),

  mcpServers: ['mcp', 'servers'] as const,
  mcpServersList: (params?: KeyParams) => withParams(['mcp', 'servers', 'list'], params),
  mcpServer: (id: number | string) => ['mcp', 'servers', String(id)] as const,
  mcpAggregations: ['mcp', 'aggregations'] as const,
  mcpAggregationsList: (params?: KeyParams) => withParams(['mcp', 'aggregations', 'list'], params),
  mcpAggregation: (id: number | string) => ['mcp', 'aggregations', String(id)] as const,
  mcpTokens: (params?: KeyParams) => withParams(['mcp', 'tokens'], params),
  mcpTools: ['mcp', 'tools'] as const,
  mcpProfiles: ['mcp', 'profiles'] as const,
  mcpExport: (params?: KeyParams) => withParams(['mcp', 'export'], params),
  mcpTokenTools: (id: number | string) => ['mcp', 'token', String(id), 'tools'] as const,
  mcpResourceTools: (kind: 'server' | 'aggregation', id: number | string) =>
    ['mcp', kind, String(id), 'tools'] as const,
  mcpResourceTokens: (kind: 'server' | 'aggregation', id: number | string) =>
    ['mcp', kind, String(id), 'tokens'] as const,
  mcpResourceTokensList: (
    kind: 'server' | 'aggregation',
    id: number | string,
    params?: KeyParams,
  ) => withParams(['mcp', kind, String(id), 'tokens', 'list'], params),

  notificationChannels: ['notifications', 'channels'] as const,
  notificationDeliveries: (params?: KeyParams) =>
    withParams(['notifications', 'deliveries'], params),

  hosts: (params?: KeyParams) => withParams(['monitor', 'hosts'], params),
  host: (id: number | string) => ['monitor', 'hosts', String(id)] as const,
  monitors: (params?: KeyParams) => withParams(['monitor', 'monitors'], params),
  monitorDetail: (id: number | string) => ['monitor', 'monitors', String(id)] as const,
  maintenanceWindows: ['monitor', 'maintenance-windows'] as const,
  statusEvents: (params?: KeyParams) => withParams(['monitor', 'status-events'], params),
  hostMetrics: (id: number | string, params?: KeyParams) =>
    withParams(['monitor', 'hosts', String(id), 'metrics'], params),
  monitorMetrics: (id: number | string, params?: KeyParams) =>
    withParams(['monitor', 'monitors', String(id), 'metrics'], params),
  statusPage: ['monitor', 'status-page'] as const,

  traffic: (params?: KeyParams) => withParams(['logs', 'traffic'], params),
  accessLogs: (params?: KeyParams) => withParams(['logs', 'access'], params),
  accessLogAttribution: (id: number | string) =>
    ['logs', 'access', 'attribution', String(id)] as const,
  auditLogs: (params?: KeyParams) => withParams(['logs', 'audit'], params),

  aiUsage: (params?: KeyParams) => withParams(['ai', 'usage'], params),
  aiUsageKeys: (params?: KeyParams) => withParams(['ai', 'usage-keys'], params),
  aiSamplingConfig: ['ai', 'sampling', 'config'] as const,
  aiSamplingSamples: (params?: KeyParams) => withParams(['ai', 'sampling', 'samples'], params),
  aiHolidays: ['ai', 'holidays'] as const,
};

export type ResourceFamily =
  | 'resources'
  | 'aggregates'
  | 'subscriptions'
  | 'notifications'
  | 'checks'
  | 'mcp'
  | 'monitor'
  | 'logs'
  | 'settings'
  | 'ai'
  | 'extensions';

const FAMILY_PREFIX: Record<ResourceFamily, readonly unknown[]> = {
  resources: ['resources'],
  aggregates: ['aggregates'],
  subscriptions: ['subscriptions'],
  notifications: ['notifications'],
  checks: ['check-runs'],
  mcp: ['mcp'],
  monitor: ['monitor'],
  logs: ['logs'],
  settings: ['settings'],
  ai: ['ai'],
  extensions: ['extensions'],
};

/** mutation 后统一失效一个资源族；不再逐处猜前缀。 */
export function invalidateByResource(client: QueryClient, family: ResourceFamily): Promise<void> {
  if (family === 'checks') {
    return Promise.all([
      client.invalidateQueries({ queryKey: ['check-runs'] }),
      client.invalidateQueries({ queryKey: ['book-source-checks'] }),
    ]).then(() => undefined);
  }
  return client.invalidateQueries({ queryKey: FAMILY_PREFIX[family] });
}

export function removeByResource(client: QueryClient, family: ResourceFamily): void {
  client.removeQueries({ queryKey: FAMILY_PREFIX[family] });
}
