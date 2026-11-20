/*
 * generateAggregateConfig 实现（S4-10 从 src/aggregates.js 搬移，函数体按原顺序
 * 拆为 ≤60 行的内部 helper，行为与输出逐字节不变）。
 * 公开入口仍是 src/aggregates.js 的 generateAggregateConfig(aggregate)，它把
 * aggregateSubscriptionNames / DEFAULT_AGGREGATE_OPTIONS 以冻结 deps 注入本函数；
 * 本目录只允许 src/aggregates.js 引用。
 */
import { findResourceById } from '../../../db.js';
import { resourcePublicPath, normalizeInterval } from '../../../resources.js';
import { normalizeRuleType, RULE_TYPE_PROXY } from '../../../legado-rules.js';
import { fetchCollectionProxies } from '../../../substore.js';
import { HttpError } from '../../../errors.js';
import {
  AGGREGATE_GROUPS,
  AGGREGATE_POLICIES,
  comment,
  pushGroup,
  quote,
  sanitizeProviderName,
  uniqueNodeName,
} from './yaml.js';
import { resolveAggregateCollection } from './collection.js';

function collectProxyNodes(proxies, aggregate) {
  const usedNames = new Set();
  const nodes = [];
  for (const rawProxy of proxies) {
    const proxy = { ...rawProxy };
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

function pushDnsSection(lines) {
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

function pushConfigHeader(lines, { aggregate, nodes, subscriptions, options }) {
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

function pushProxyGroups(lines, nodeNames) {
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

function collectRuleProviders(aggregate) {
  const providerLines = [];
  const ruleLines = [];
  const usedProviders = new Set();
  const skipped = [];
  let providerCount = 0;

  for (const id of aggregate.ruleIds || []) {
    const resource = findResourceById(id);
    if (
      !resource ||
      resource.kind !== 'rules' ||
      normalizeRuleType(resource.ruleType) !== RULE_TYPE_PROXY
    ) {
      continue;
    }
    if (!resource.enabled) {
      skipped.push(resource.name);
      continue;
    }

    let providerName = sanitizeProviderName(`rules_${resource.slug}`);
    let suffix = 2;
    while (usedProviders.has(providerName)) {
      providerName = sanitizeProviderName(`rules_${resource.slug}_${suffix}`);
      suffix += 1;
    }
    usedProviders.add(providerName);

    const tokenQuery = resource.accessToken
      ? `?token=${encodeURIComponent(resource.accessToken)}`
      : '';
    const publicPath = resourcePublicPath(resource) || `/rules/proxy/${resource.slug}.list`;
    const url = `{{BASE}}${publicPath}${tokenQuery}`;
    const behavior = ['classical', 'domain', 'ipcidr'].includes(resource.behavior)
      ? resource.behavior
      : 'classical';
    const format = resource.format === 'yaml' ? 'yaml' : 'text';
    const policy = AGGREGATE_POLICIES.includes(aggregate.rulePolicies?.[String(id)])
      ? aggregate.rulePolicies[String(id)]
      : AGGREGATE_GROUPS.proxy;

    providerLines.push(`  ${quote(providerName)}:`);
    providerLines.push('    type: http');
    providerLines.push(`    behavior: ${behavior}`);
    providerLines.push(`    format: ${format}`);
    providerLines.push(`    url: ${quote(url)}`);
    providerLines.push(`    interval: ${normalizeInterval(resource.interval)}`);
    providerLines.push(`    path: ${quote(`./rules/${providerName}.yaml`)}`);
    ruleLines.push(`RULE-SET,${providerName},${policy}`);
    providerCount += 1;
  }

  return { providerLines, ruleLines, skipped, providerCount };
}

function appendRuleSections(lines, { providerLines, ruleLines, skipped }) {
  if (skipped.length) {
    lines.push('');
    for (const name of skipped) {
      lines.push(`# 规则集「${comment(name)}」未发布，已跳过`);
    }
  }

  if (providerLines.length) {
    lines.push('');
    lines.push('rule-providers:');
    lines.push(...providerLines);
  }

  lines.push('');
  lines.push('rules:');
  for (const rule of ruleLines) lines.push(`  - ${quote(rule)}`);
  lines.push(`  - ${quote(`MATCH,${AGGREGATE_GROUPS.match}`)}`);
  lines.push('');
}

export async function buildAggregateConfig(aggregate, deps) {
  const collection = await resolveAggregateCollection(aggregate, deps);
  const proxies = await fetchCollectionProxies(collection);
  if (!proxies.length) {
    throw new HttpError(502, `订阅聚合「${aggregate.name}」中没有可用节点`);
  }

  const nodes = collectProxyNodes(proxies, aggregate);
  const nodeNames = nodes.map((node) => node.name);
  const options = { ...deps.DEFAULT_AGGREGATE_OPTIONS, ...(aggregate.options || {}) };
  const lines = [];
  const subscriptions = deps.aggregateSubscriptionNames(aggregate);
  pushConfigHeader(lines, { aggregate, nodes, subscriptions, options });
  pushProxyGroups(lines, nodeNames);
  const providers = collectRuleProviders(aggregate);
  appendRuleSections(lines, providers);

  return {
    content: lines.join('\n'),
    stats: {
      proxies: nodes.length,
      providers: providers.providerCount,
      rules: providers.ruleLines.length + 1,
      skipped: providers.skipped.length,
    },
  };
}
