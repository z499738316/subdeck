/*
 * 聚合订阅配置生成（纯实现）：deps 提供 fetchCollectionProxies /
 * aggregateSubscriptionNames / DEFAULT_AGGREGATE_OPTIONS 以及 collection deps。
 * 旧 wrapper（./generate.js）注入旧 substore 实现。
 */
import { HttpError } from '../../../../infra/errors.js';
import { AGGREGATE_GROUPS, comment, pushGroup, quote, uniqueNodeName } from './yaml.js';
import { resolveAggregateCollectionWithDeps } from './collection-core.js';

interface AggregateConfigInput {
  id?: unknown;
  name?: unknown;
  collection?: string;
  revision?: unknown;
  options?: Record<string, unknown> | null;
}

type ProxyNode = Record<string, unknown>;

interface GenerateConfigDeps {
  fetchCollectionProxies(collection: string): Promise<ProxyNode[]>;
  aggregateSubscriptionNames(aggregate: AggregateConfigInput): string[];
  DEFAULT_AGGREGATE_OPTIONS: Record<string, unknown>;
  isSubscriptionEnabled(name: string): boolean;
  ensureAggregateCollection(
    name: string,
    subscriptions: string[],
    options: {
      displayName?: unknown;
      revision?: unknown;
      readCurrentRevision?: (() => unknown) | null;
    },
  ): Promise<unknown>;
  aggregateCollectionName(aggregateId: unknown): string;
}

interface GeneratedConfigStats {
  proxies: number;
  providers: number;
  rules: number;
  skipped: number;
}

interface GeneratedConfig {
  content: string;
  stats: GeneratedConfigStats;
}

interface ConfigHeaderInput {
  aggregate: AggregateConfigInput;
  nodes: ProxyNode[];
  subscriptions: string[];
  options: Record<string, unknown>;
}

function collectProxyNodes(proxies: ProxyNode[], aggregate: AggregateConfigInput): ProxyNode[] {
  const usedNames = new Set<string>();
  const nodes: ProxyNode[] = [];
  for (const rawProxy of proxies) {
    const proxy: ProxyNode = { ...rawProxy };
    for (const key of Object.keys(proxy)) {
      if (key.startsWith('_')) delete proxy[key];
    }
    const finalName = uniqueNodeName(proxy.name, usedNames);
    if (!finalName) continue;
    proxy.name = finalName;
    nodes.push(proxy);
  }
  if (!nodes.length) {
    throw new HttpError(502, `订阅聚合「${aggregate.name}」中没有可用节点`);
  }
  return nodes;
}

function pushDnsSection(lines: string[]): void {
  lines.push('');
  lines.push('dns:');
  lines.push('  enable: true');
  lines.push('  ipv6: false');
  lines.push('  enhanced-mode: fake-ip');
  lines.push('  fake-ip-range: 198.18.0.1/16');
  lines.push('  fake-ip-filter:');
  lines.push('    - "*.lan"');
  lines.push('    - "*.local"');
  lines.push('  nameserver:');
  lines.push('    - "223.5.5.5"');
  lines.push('    - "119.29.29.29"');
  lines.push('  fallback:');
  lines.push('    - "https://1.1.1.1/dns-query"');
  lines.push('    - "https://8.8.8.8/dns-query"');
}

function pushConfigHeader(
  lines: string[],
  { aggregate, nodes, subscriptions, options }: ConfigHeaderInput,
): void {
  lines.push('# Sub-Deck 聚合配置');
  const sourceLabel = subscriptions.length
    ? `代理订阅 ${subscriptions.map((name) => `「${comment(name)}」`).join('、')}`
    : `组合订阅「${comment(aggregate.collection)}」`;
  lines.push(`# 节点来源：${sourceLabel}`);
  lines.push(`# 节点数量：${nodes.length}`);
  lines.push('# 由 Sub-Deck 自动生成，请勿手动修改');
  lines.push('');
  lines.push(`mixed-port: ${options.mixedPort}`);
  lines.push(`allow-lan: ${Boolean(options.allowLan)}`);
  lines.push('mode: rule');
  lines.push('log-level: info');
  lines.push(`ipv6: ${Boolean(options.ipv6)}`);
  if (options.dns === 'fake-ip') {
    pushDnsSection(lines);
  }
  lines.push('');
  lines.push('proxies:');
  for (const node of nodes) lines.push(`  - ${JSON.stringify(node)}`);
  lines.push('');
  lines.push('proxy-groups:');
}

function pushProxyGroups(lines: string[], nodeNames: unknown[]): void {
  pushGroup(lines, AGGREGATE_GROUPS.proxy, 'select', [
    AGGREGATE_GROUPS.auto,
    'DIRECT',
    ...nodeNames,
  ]);
  pushGroup(lines, AGGREGATE_GROUPS.auto, 'url-test', nodeNames, [
    `url: "http://www.gstatic.com/generate_204"`,
    'interval: 300',
    'tolerance: 50',
    'lazy: true',
  ]);
  pushGroup(lines, AGGREGATE_GROUPS.direct, 'select', ['DIRECT', AGGREGATE_GROUPS.proxy]);
  pushGroup(lines, AGGREGATE_GROUPS.match, 'select', [AGGREGATE_GROUPS.proxy, 'DIRECT']);
}

/*
 * 订阅聚合的公开输出是 Sub-Store 透传（`/sub/<slug>` 走 fetchAggregateFormat），
 * 本生成器只服务预览。资源直链停用后不再生成 rule-providers：订阅聚合没有
 * ruleIds 成员语义，预览中保持只有策略组与 MATCH，避免输出资源直链/资源 token。
 */
function appendRuleSection(lines: string[]): void {
  lines.push('');
  lines.push('rules:');
  lines.push(`  - ${quote(`MATCH,${AGGREGATE_GROUPS.match}`)}`);
  lines.push('');
}

export async function buildAggregateConfigWithDeps(
  aggregate: AggregateConfigInput,
  deps: GenerateConfigDeps,
): Promise<GeneratedConfig> {
  const collection = await resolveAggregateCollectionWithDeps(aggregate, deps);
  const proxies = await deps.fetchCollectionProxies(collection);
  if (!proxies.length) {
    throw new HttpError(502, `订阅聚合「${aggregate.name}」中没有可用节点`);
  }

  const nodes = collectProxyNodes(proxies, aggregate);
  const nodeNames = nodes.map((node) => node.name);
  const options: Record<string, unknown> = {
    ...deps.DEFAULT_AGGREGATE_OPTIONS,
    ...(aggregate.options || {}),
  };
  const lines: string[] = [];
  const subscriptions = deps.aggregateSubscriptionNames(aggregate);
  pushConfigHeader(lines, { aggregate, nodes, subscriptions, options });
  pushProxyGroups(lines, nodeNames);
  appendRuleSection(lines);

  return {
    content: lines.join('\n'),
    stats: {
      proxies: nodes.length,
      providers: 0,
      rules: 1,
      skipped: 0,
    },
  };
}
