/*
 * 整包配置 YAML 渲染：注释头 → 顶层设置 → proxy-providers → proxy-groups →
 * rule-providers → rules。用户可控字符串一律经 quote；注释行经 commentText；设置经 yamlScalar。
 */
import { PROFILE_DEFAULT_TEST_URL, PROFILE_SETTING_ORDER } from '../constants.js';
import type {
  NormalizedProfileConfig,
  ProfileAggregateRow,
  SkippedProfileItem,
} from '../constants.js';
import { normalizeInterval } from '../interval.js';
import { commentText, quote, yamlScalar } from './format.js';
import type { EmittedProfileGroup } from './groups.js';
import type { ProxyProvider, RuleProvider } from './sources.js';

interface RenderProfileOptions {
  aggregate: ProfileAggregateRow | null;
  skipped: SkippedProfileItem[];
  config: NormalizedProfileConfig;
  providers: ProxyProvider[];
  emittedGroups: EmittedProfileGroup[];
  ruleProviders: RuleProvider[];
  rulePolicy: string;
  finalPolicy: string;
}

function renderHeader(
  lines: string[],
  aggregate: ProfileAggregateRow | null,
  skipped: SkippedProfileItem[],
  config: NormalizedProfileConfig,
): void {
  lines.push('# Sub-Deck 整包配置');
  lines.push(`# 名称：${commentText(aggregate?.name || '')}`);
  lines.push('# 由 Sub-Deck 自动生成，请勿手动修改');
  for (const item of skipped) {
    lines.push(
      `# 已跳过${item.type === 'subscription' ? '代理订阅' : '规则集'}「${commentText(item.name)}」：${commentText(item.reason)}`,
    );
  }
  lines.push('');
  for (const key of PROFILE_SETTING_ORDER) {
    lines.push(`${key}: ${yamlScalar(config.settings?.[key])}`);
  }
}

function renderProxyProviders(lines: string[], providers: ProxyProvider[]): void {
  if (providers.length) {
    lines.push('');
    lines.push('proxy-providers:');
    for (const provider of providers) {
      lines.push(`  ${quote(provider.name)}:`);
      lines.push('    type: http');
      lines.push(`    url: ${quote(provider.url)}`);
      lines.push(`    interval: ${provider.interval}`);
      lines.push(`    path: ${quote(provider.path)}`);
      lines.push('    health-check:');
      lines.push('      enable: true');
      lines.push(`      url: ${quote(PROFILE_DEFAULT_TEST_URL)}`);
      lines.push('      interval: 300');
    }
  }
}

function renderProxyGroups(lines: string[], emittedGroups: EmittedProfileGroup[]): void {
  if (emittedGroups.length) {
    lines.push('');
    lines.push('proxy-groups:');
    for (const item of emittedGroups) {
      const { group, proxies, use } = item;
      lines.push(`  - name: ${quote(group.name)}`);
      lines.push(`    type: ${group.type}`);
      if (group.type === 'url-test' || group.type === 'fallback' || group.type === 'load-balance') {
        lines.push(`    url: ${quote(group.testUrl || PROFILE_DEFAULT_TEST_URL)}`);
        lines.push(`    interval: ${normalizeInterval(group.interval, 300)}`);
      }
      if (group.type === 'url-test') lines.push('    tolerance: 50');
      if (group.type === 'load-balance') lines.push('    strategy: round-robin');
      if (group.type === 'url-test' || group.type === 'fallback' || group.type === 'load-balance') {
        lines.push('    lazy: true');
      }
      if (proxies.length) {
        lines.push('    proxies:');
        for (const name of proxies) lines.push(`      - ${quote(name)}`);
      }
      if (use.length) {
        lines.push('    use:');
        for (const name of use) lines.push(`      - ${quote(name)}`);
      }
    }
  }
}

function renderRuleProviders(lines: string[], ruleProviders: RuleProvider[]): void {
  if (ruleProviders.length) {
    lines.push('');
    lines.push('rule-providers:');
    for (const provider of ruleProviders) {
      lines.push(`  ${quote(provider.name)}:`);
      lines.push('    type: http');
      lines.push(`    behavior: ${provider.behavior}`);
      lines.push(`    format: ${provider.format}`);
      lines.push(`    url: ${quote(provider.url)}`);
      lines.push(`    interval: ${provider.interval}`);
      lines.push(`    path: ${quote(provider.path)}`);
    }
  }
}

function renderRules(
  lines: string[],
  ruleProviders: RuleProvider[],
  rulePolicy: string,
  finalPolicy: string,
): void {
  lines.push('');
  lines.push('rules:');
  for (const provider of ruleProviders) {
    lines.push(`  - ${quote(`RULE-SET,${provider.name},${rulePolicy}`)}`);
  }
  lines.push(`  - ${quote(`MATCH,${finalPolicy}`)}`);
  lines.push('');
}

export function renderProfileLines({
  aggregate,
  skipped,
  config,
  providers,
  emittedGroups,
  ruleProviders,
  rulePolicy,
  finalPolicy,
}: RenderProfileOptions): string[] {
  const lines: string[] = [];
  renderHeader(lines, aggregate, skipped, config);
  renderProxyProviders(lines, providers);
  renderProxyGroups(lines, emittedGroups);
  renderRuleProviders(lines, ruleProviders);
  renderRules(lines, ruleProviders, rulePolicy, finalPolicy);
  return lines;
}
