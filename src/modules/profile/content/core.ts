/*
 * 整包配置 YAML 生成（纯实现）：deps 提供 normalizeProfileConfig /
 * isSubscriptionEnabled / findResourceById / readAggregateRow / subscriptionLinkInfo。
 * 旧 wrapper（./index.js）注入旧 db/门面实现，签名不变。
 */
import { HttpError } from '../../../infra/errors.js';
import { planGroups, resolvePolicies } from './groups.js';
import { renderProfileLines } from './render.js';
import { buildProxyProviders, buildRuleProviders } from './sources.js';
import type { EmittedProfileGroup } from './groups.js';
import type { ProfileContentReport, ProxyProvider, RuleProvider } from './sources.js';
import type {
  NormalizedProfileConfig,
  NormalizedProfileResult,
  ProfileAggregateRow,
  ProfileContentDeps,
  SkippedProfileItem,
} from '../constants.js';

interface BuildProfileContentOptions {
  baseUrl?: unknown;
  maskTokens?: boolean;
  createLinks?: boolean;
  normalize?: boolean;
  allowSoftSkipped?: boolean;
}

export interface ProfileContentStats {
  subscriptions: number;
  enabledSubscriptions: number;
  rules: number;
  enabledRules: number;
  groups: number;
  emittedGroups: number;
  providers: number;
  ruleProviders: number;
  skipped: number;
  bytes: number;
}

export interface ProfileContentResult {
  content: string;
  stats: ProfileContentStats;
  warnings: string[];
  skipped: SkippedProfileItem[];
}

interface ContentStatsInput {
  providers: ProxyProvider[];
  ruleProviders: RuleProvider[];
  emittedGroups: EmittedProfileGroup[];
  skipped: SkippedProfileItem[];
}

function assertHasMembers(
  configuredMembers: number,
  { warnings, skipped }: ProfileContentReport,
  allowSoftSkipped = false,
): void {
  if (configuredMembers > 0 && skipped.length >= configuredMembers) {
    const onlyMissingLinks =
      allowSoftSkipped && skipped.every((item) => item.reason === '订阅链接尚未创建');
    if (!onlyMissingLinks) {
      throw new HttpError(409, '没有可用成员，无法生成整包配置', {
        code: 'profile_no_members',
        warnings,
        skipped,
      });
    }
  }
  if (configuredMembers === 0) {
    throw new HttpError(409, '还没有配置订阅或规则集，无法生成整包配置', {
      code: 'profile_no_members',
      warnings: ['还没有配置订阅或规则集'],
      skipped,
    });
  }
}

function contentStats(
  config: NormalizedProfileConfig,
  content: string,
  { providers, ruleProviders, emittedGroups, skipped }: ContentStatsInput,
): ProfileContentStats {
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
  aggregate: ProfileAggregateRow | null,
  {
    baseUrl = '',
    maskTokens = false,
    createLinks = true,
    normalize = true,
    allowSoftSkipped = false,
  }: BuildProfileContentOptions = {},
  deps: ProfileContentDeps,
): ProfileContentResult {
  if (!deps) throw new Error('buildProfileContentCore 需要 deps');
  const { config }: NormalizedProfileResult = normalize
    ? deps.normalizeProfileConfig(aggregate?.config || {}, { strict: false })
    : ({ config: aggregate?.config || {} } as NormalizedProfileResult); // 边界：normalize=false 时调用方传入已归一化配置
  const warnings: string[] = [];
  const skipped: SkippedProfileItem[] = [];
  const report: ProfileContentReport = { warnings, skipped };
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
  assertHasMembers(configuredMembers, report, allowSoftSkipped);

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
