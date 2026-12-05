/*
 * 整包配置 YAML 生成（纯实现）：deps 提供 normalizeProfileConfig /
 * isSubscriptionEnabled / findResourceById / readAggregateRow / subscriptionLinkInfo。
 * 旧 wrapper（./index.js）注入旧 db/门面实现，签名不变。
 */
import { HttpError } from '../../../infra/errors.js';
import { planGroups, resolvePolicies } from './groups.js';
import { renderProfileLines } from './render.js';
import { buildProxyProviders, buildRuleProviders } from './sources.js';

function assertHasMembers(configuredMembers, { warnings, skipped }) {
  if (configuredMembers > 0 && skipped.length >= configuredMembers) {
    throw new HttpError(409, '没有可用成员，无法生成整包配置', {
      code: 'profile_no_members',
      warnings,
      skipped,
    });
  }
  if (configuredMembers === 0) {
    throw new HttpError(409, '还没有配置订阅或规则集，无法生成整包配置', {
      code: 'profile_no_members',
      warnings: ['还没有配置订阅或规则集'],
      skipped,
    });
  }
}

function contentStats(config, content, { providers, ruleProviders, emittedGroups, skipped }) {
  return {
    subscriptions: config.subscriptions?.length || 0,
    enabledSubscriptions: providers.length,
    rules: config.rules?.length || 0,
    enabledRules: ruleProviders.length,
    groups: config.groups?.length || 0,
    emittedGroups: emittedGroups.length,
    providers: providers.length,
    ruleProviders: ruleProviders.length,
    skipped: skipped.length,
    bytes: Buffer.byteLength(content, 'utf8'),
  };
}

export function buildProfileContentCore(
  aggregate,
  { baseUrl = '', maskTokens = false, createLinks = true, normalize = true } = {},
  deps,
) {
  if (!deps) throw new Error('buildProfileContentCore 需要 deps');
  const { config } = normalize
    ? deps.normalizeProfileConfig(aggregate?.config || {}, { strict: false })
    : { config: aggregate?.config || {} };
  const warnings = [];
  const skipped = [];
  const report = { warnings, skipped };
  const configuredMembers = (config.subscriptions?.length || 0) + (config.rules?.length || 0);

  const { providers, usedProviderPaths } = buildProxyProviders(
    config,
    { baseUrl, maskTokens, createLinks },
    report,
    deps,
  );
  const ruleProviders = buildRuleProviders(
    config,
    usedProviderPaths,
    { baseUrl, maskTokens, aggregate },
    report,
    deps,
  );
  assertHasMembers(configuredMembers, report);

  const { emitted, emittedGroups } = planGroups(config, providers, warnings);
  const { finalPolicy, rulePolicy } = resolvePolicies(config, emitted, warnings);

  const lines = renderProfileLines({
    aggregate,
    skipped,
    config,
    providers,
    emittedGroups,
    ruleProviders,
    rulePolicy,
    finalPolicy,
  });
  const content = lines.join('\n');
  return {
    content,
    stats: contentStats(config, content, { providers, ruleProviders, emittedGroups, skipped }),
    warnings,
    skipped,
  };
}
