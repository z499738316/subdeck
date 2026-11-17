/*
 * 整包配置的 proxy-providers 与 rule-providers：跳过停用/不可用成员并记录 warnings/skipped，
 * 生成去重后的 provider 名称与客户端落盘路径；URL 中的 token 按 maskTokens 掩码。
 */
import { findResourceById, isSubscriptionEnabled } from '../../../db.js';
import { normalizeRuleType, RULE_TYPE_PROXY } from '../../../legado-rules.js';
import { normalizeInterval } from '../../../resources.js';
import { readAggregateRow } from '../aggregate-row.js';
import { publicUrl, sanitizeFilePart } from './format.js';
import { subscriptionLinkInfo } from './links.js';

function resolveRuleSource(entry) {
  if (entry.type === 'aggregate') {
    const aggregate = readAggregateRow(entry.id);
    if (
      !aggregate ||
      aggregate.kind !== 'rules' ||
      normalizeRuleType(aggregate.config?.ruleType) !== RULE_TYPE_PROXY
    ) {
      return null;
    }
    return {
      enabled: Boolean(aggregate.enabled),
      name: aggregate.name,
      slug: aggregate.slug,
      behavior: aggregate.config?.behavior || 'classical',
      format: aggregate.config?.format || 'text',
      accessToken: aggregate.accessToken || '',
      interval: entry.interval,
    };
  }
  const resource = findResourceById(entry.id);
  if (
    !resource ||
    resource.kind !== 'rules' ||
    normalizeRuleType(resource.ruleType) !== RULE_TYPE_PROXY
  ) {
    return null;
  }
  return {
    enabled: Boolean(resource.enabled),
    name: resource.name,
    slug: resource.slug,
    behavior: resource.behavior || 'classical',
    format: resource.format || 'text',
    accessToken: resource.accessToken || '',
    interval: entry.interval,
  };
}

export function buildProxyProviders(
  config,
  { baseUrl, maskTokens, createLinks },
  { warnings, skipped },
) {
  const providers = [];
  const usedProviderPaths = new Set();
  for (const subscription of config.subscriptions || []) {
    if (!isSubscriptionEnabled(subscription.name)) {
      skipped.push({ type: 'subscription', name: subscription.name, reason: '已停用' });
      warnings.push(`代理订阅「${subscription.name}」已停用，已跳过`);
      continue;
    }
    const link = subscriptionLinkInfo(subscription.name, { create: createLinks });
    let providerPath = `./proxy-providers/${sanitizeFilePart(subscription.name, 'subscription')}.yaml`;
    let pathSuffix = 2;
    while (usedProviderPaths.has(providerPath)) {
      providerPath = `./proxy-providers/${sanitizeFilePart(subscription.name, 'subscription')}_${pathSuffix}.yaml`;
      pathSuffix += 1;
    }
    usedProviderPaths.add(providerPath);
    providers.push({
      name: subscription.name,
      interval: normalizeInterval(subscription.interval, 3600),
      path: providerPath,
      url: publicUrl(baseUrl, link.publicPath, link.accessToken, maskTokens),
    });
  }
  return { providers, usedProviderPaths };
}

/** 规则源不可用（已删除/非代理规则）或已停用时记录跳过并返回 true。 */
function skipRuleSource(entry, source, { warnings, skipped }) {
  if (!source) {
    skipped.push({
      type: 'rule',
      name: entry.name || `#${entry.id}`,
      reason: '已删除或不可用',
    });
    warnings.push(`规则集「${entry.name || `#${entry.id}`}」不存在或不可用，已跳过`);
    return true;
  }
  if (!source.enabled) {
    skipped.push({ type: 'rule', name: source.name, reason: '已停用' });
    warnings.push(`规则集「${source.name}」已停用，已跳过`);
    return true;
  }
  return false;
}

/** provider 名称与落盘路径去重：名称按 _N 后缀递增，路径与订阅路径共享占用表。 */
function allocateRuleProviderName(entry, source, usedProviderNames, usedPaths) {
  let providerName = sanitizeFilePart(`rules_${source.slug}`, `rules_${entry.id}`);
  let suffix = 2;
  while (usedProviderNames.has(providerName)) {
    providerName = sanitizeFilePart(`rules_${source.slug}_${suffix}`, `rules_${entry.id}`);
    suffix += 1;
  }
  usedProviderNames.add(providerName);
  let path = `./rules/${providerName}.yaml`;
  let pathSuffix = 2;
  while (usedPaths.has(path)) {
    path = `./rules/${providerName}_${pathSuffix}.yaml`;
    pathSuffix += 1;
  }
  usedPaths.add(path);
  return { providerName, path };
}

export function buildRuleProviders(config, usedProviderPaths, { baseUrl, maskTokens }, report) {
  const ruleProviders = [];
  const usedProviderNames = new Set();
  const usedPaths = new Set(usedProviderPaths);
  for (const entry of config.rules || []) {
    const source = resolveRuleSource(entry);
    if (skipRuleSource(entry, source, report)) continue;
    const { providerName, path } = allocateRuleProviderName(
      entry,
      source,
      usedProviderNames,
      usedPaths,
    );
    const behavior = ['classical', 'domain', 'ipcidr'].includes(source.behavior)
      ? source.behavior
      : 'classical';
    const format = source.format === 'yaml' ? 'yaml' : 'text';
    ruleProviders.push({
      name: providerName,
      behavior,
      format,
      interval: normalizeInterval(source.interval, 86400),
      path,
      url: publicUrl(baseUrl, `/rules/proxy/${source.slug}.list`, source.accessToken, maskTokens),
    });
  }
  return ruleProviders;
}
