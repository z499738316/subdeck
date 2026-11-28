import { HttpError } from '../../../errors.js';
import { normalizeProfileConfig } from '../normalize/index.js';
import { planGroups, resolvePolicies } from './groups.js';
import { renderProfileLines } from './render.js';
import { buildProxyProviders, buildRuleProviders } from './sources.js';

/** 全部成员被跳过或根本没有成员时抛 409 profile_no_members。 */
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

/**
 * 生成整包 YAML。返回内容始终是确定性字节串（不含时间戳/随机值）。
 * baseUrl 为空时保留 {{BASE}} 占位符；调用方按请求替换。
 * 产生顺序：proxy-providers → rule-providers → 409 检查 → 策略组 → 最终规则 → 渲染。
 */
export function buildProfileContent(
  aggregate,
  { baseUrl = '', maskTokens = false, createLinks = true, normalize = true } = {},
) {
  const { config } = normalize
    ? normalizeProfileConfig(aggregate?.config || {}, { strict: false })
    : { config: aggregate?.config || {} };
  const warnings = [];
  const skipped = [];
  const report = { warnings, skipped };
  const configuredMembers = (config.subscriptions?.length || 0) + (config.rules?.length || 0);

  const { providers, usedProviderPaths } = buildProxyProviders(
    config,
    { baseUrl, maskTokens, createLinks },
    report,
  );
  const ruleProviders = buildRuleProviders(
    config,
    usedProviderPaths,
    { baseUrl, maskTokens, aggregate },
    report,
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
