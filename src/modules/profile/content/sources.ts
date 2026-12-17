/*
 * 整包配置的 proxy-providers 与 rule-providers：跳过停用/不可用成员并记录 warnings/skipped，
 * 生成去重后的 provider 名称与客户端落盘路径；URL 中的 token 按 maskTokens 掩码。
 */
import { isAggregateExpired } from '../../../shared/aggregate-expiry.js';
import { normalizeRuleType, RULE_TYPE_PROXY } from '../../legado/rules/index.js';
import { normalizeInterval } from '../interval.js';
import {
  aggregateProviderKey,
  aggregateProviderName,
} from '../../../shared/aggregate-provider-key.js';
import { publicUrl, sanitizeFilePart } from './format.js';
import type {
  NormalizedProfileConfig,
  ProfileAggregateRow,
  ProfileContentDeps,
  ProfileRule,
  SkippedProfileItem,
} from '../constants.js';

export interface ProxyProvider {
  name: string;
  interval: number;
  path: string;
  url: string;
}

export interface RuleProvider {
  name: string;
  behavior: string;
  format: string;
  interval: number;
  path: string;
  url: string;
}

export interface ProfileContentReport {
  warnings: string[];
  skipped: SkippedProfileItem[];
}

interface RuleSource {
  enabled: boolean;
  expired?: boolean;
  name?: string;
  behavior: string;
  format: string;
  interval: number;
}

function resolveRuleSource(entry: ProfileRule, deps: ProfileContentDeps): RuleSource | null {
  if (entry.type === 'aggregate') {
    const aggregate = deps.readAggregateRow(entry.id);
    if (
      !aggregate ||
      aggregate.kind !== 'rules' ||
      normalizeRuleType(aggregate.config?.ruleType) !== RULE_TYPE_PROXY
    ) {
      return null;
    }
    return {
      enabled: Boolean(aggregate.enabled),
      expired: isAggregateExpired(aggregate.expiresAt),
      name: aggregate.name,
      behavior: aggregate.config?.behavior || 'classical',
      format: aggregate.config?.format || 'text',
      interval: entry.interval,
    };
  }
  const resource = deps.findResourceById(entry.id);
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
    behavior: resource.behavior || 'classical',
    format: resource.format || 'text',
    interval: entry.interval,
  };
}

export function buildProxyProviders(
  config: NormalizedProfileConfig,
  {
    baseUrl,
    maskTokens,
    createLinks,
  }: { baseUrl?: unknown; maskTokens?: boolean; createLinks?: boolean },
  { warnings, skipped }: ProfileContentReport,
  deps: ProfileContentDeps,
): { providers: ProxyProvider[]; usedProviderPaths: Set<string> } {
  const providers: ProxyProvider[] = [];
  const usedProviderPaths = new Set<string>();
  for (const subscription of config.subscriptions || []) {
    if (deps.subscriptionExists && !deps.subscriptionExists(subscription.name)) {
      skipped.push({ type: 'subscription', name: subscription.name, reason: '已删除或不可用' });
      warnings.push(`代理订阅「${subscription.name}」已删除或不可用，已跳过`);
      continue;
    }
    if (!deps.isSubscriptionEnabled(subscription.name)) {
      skipped.push({ type: 'subscription', name: subscription.name, reason: '已停用' });
      warnings.push(`代理订阅「${subscription.name}」停用，已跳过`);
      continue;
    }
    const link = deps.subscriptionLinkInfo(subscription.name, { create: createLinks });
    if (!link) {
      skipped.push({ type: 'subscription', name: subscription.name, reason: '订阅链接尚未创建' });
      warnings.push(`代理订阅「${subscription.name}」链接尚未创建，已跳过`);
      continue;
    }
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

/** 规则源不可用（已删除/非代理规则）或处于停用状态时记录跳过并返回 true。 */
function skipRuleSource(
  entry: ProfileRule,
  source: RuleSource | null,
  { warnings, skipped }: ProfileContentReport,
): boolean {
  if (!source) {
    skipped.push({
      type: 'rule',
      name: entry.name || `#${entry.id}`,
      reason: '已删除或不可用',
    });
    warnings.push(`规则集「${entry.name || `#${entry.id}`}」不存在或不可用，已跳过`);
    return true;
  }
  if (source.expired) {
    skipped.push({ type: 'rule', name: source.name, reason: '已到期' });
    warnings.push(`规则集「${source.name}」已到期，已跳过`);
    return true;
  }
  if (!source.enabled) {
    skipped.push({ type: 'rule', name: source.name, reason: '已停用' });
    warnings.push(`规则集「${source.name}」停用，已跳过`);
    return true;
  }
  return false;
}

/** provider 名称与落盘路径：key 不透明（不含资源 slug/id），名称按 _N 后缀去重。 */
function allocateRuleProviderName(
  key: string,
  usedProviderNames: Set<string>,
  usedPaths: Set<string>,
): { providerName: string; path: string } {
  const base = aggregateProviderName(key) || 'rules_provider';
  let providerName = base;
  let suffix = 2;
  while (usedProviderNames.has(providerName)) {
    providerName = `${base}_${suffix}`;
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

export function buildRuleProviders(
  config: NormalizedProfileConfig,
  usedProviderPaths: Set<string>,
  {
    baseUrl,
    maskTokens,
    aggregate,
  }: { baseUrl?: unknown; maskTokens?: boolean; aggregate?: ProfileAggregateRow | null },
  report: ProfileContentReport,
  deps: ProfileContentDeps,
): RuleProvider[] {
  const ruleProviders: RuleProvider[] = [];
  const usedProviderNames = new Set<string>();
  const usedPaths = new Set<string>(usedProviderPaths);
  // 预览态（未保存）没有 id，用 slug 作为稳定 scope，仅用于展示同一路径形态；
  // 正式保存后 id 固定，生成与公开路由使用同一 id scope。
  const profileScope =
    Number(aggregate?.id) > 0 ? Number(aggregate?.id) : String(aggregate?.slug || '');
  const profileSlug = String(aggregate?.slug || '');
  const profileToken = aggregate?.accessToken || '';
  for (const entry of config.rules || []) {
    const source = resolveRuleSource(entry, deps);
    if (skipRuleSource(entry, source, report)) continue;
    if (!source) continue;
    const key =
      entry && (entry.type === 'resource' || entry.type === 'aggregate')
        ? aggregateProviderKey(profileScope, entry.type, entry.id)
        : '';
    if (!key) continue;
    const { providerName, path } = allocateRuleProviderName(key, usedProviderNames, usedPaths);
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
      // 生成方 profile 自身路径 + profile token；不引用成员资源直链/token。
      url: publicUrl(baseUrl, `/profile/${profileSlug}/rule/${key}`, profileToken, maskTokens),
    });
  }
  return ruleProviders;
}
