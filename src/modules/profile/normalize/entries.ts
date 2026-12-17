/*
 * 整包配置的代理订阅与规则集归一化。
 * reporter.addError / addWarning 由 normalizeProfileConfig 按 strict 创建；
 * 每个条目最多报一个错误（forEach 内 return 只跳过当前条目）。
 */
import { isAggregateExpired } from '../../../shared/aggregate-expiry.js';
import { normalizeRuleType, RULE_TYPE_PROXY } from '../../legado/rules/index.js';
import { MAX_SUBSCRIPTION_NAME, PROFILE_LIMITS } from '../constants.js';
import type {
  ProfileAddError,
  ProfileNormalizeDeps,
  ProfileReporter,
  ProfileRule,
  ProfileSubscription,
} from '../constants.js';
import {
  hasForbiddenNameChar,
  parseRuleEntry,
  parseSubscriptionEntry,
  textLength,
} from './parse.js';
import type { ParsedRuleEntry } from './parse.js';

interface RuleTarget {
  name: string | undefined;
  enabled: boolean;
  expired?: boolean;
  valid: boolean;
}

export function normalizeSubscriptions(
  rawSubscriptions: unknown,
  { addError, addWarning }: ProfileReporter,
  deps: ProfileNormalizeDeps,
): ProfileSubscription[] {
  const subscriptions: ProfileSubscription[] = [];
  const subscriptionNames = new Set<string>();
  if (rawSubscriptions !== undefined && rawSubscriptions !== null) {
    if (!Array.isArray(rawSubscriptions)) {
      addError('subscriptions', '代理订阅列表格式不正确');
    } else {
      if (rawSubscriptions.length > PROFILE_LIMITS.subscriptions) {
        addError('subscriptions', `代理订阅最多 ${PROFILE_LIMITS.subscriptions} 个`);
      }
      rawSubscriptions.slice(0, PROFILE_LIMITS.subscriptions).forEach((item: unknown, index) => {
        const entry = parseSubscriptionEntry(item);
        if (!entry.name) {
          addError(`subscriptions.${index}.name`, '代理订阅名称不能为空');
          return;
        }
        if (textLength(entry.name) > MAX_SUBSCRIPTION_NAME) {
          addError(
            `subscriptions.${index}.name`,
            `代理订阅名称不能超过 ${MAX_SUBSCRIPTION_NAME} 个字符`,
          );
          return;
        }
        if (hasForbiddenNameChar(entry.name)) {
          addError(`subscriptions.${index}.name`, '代理订阅名称不能包含逗号、换行或控制字符');
          return;
        }
        if (subscriptionNames.has(entry.name)) {
          addWarning(`代理订阅「${entry.name}」重复，已忽略`);
          return;
        }
        subscriptionNames.add(entry.name);
        if (!deps.isSubscriptionEnabled(entry.name)) {
          addWarning(`代理订阅「${entry.name}」停用，生成时会跳过`);
        }
        subscriptions.push({ name: entry.name, interval: entry.interval });
      });
    }
  }
  return subscriptions;
}

/** 查找规则集引用的资源/聚合：不存在或不是代理规则时报错并返回 valid=false。 */
function resolveRuleTarget(
  entry: ParsedRuleEntry,
  index: number,
  addError: ProfileAddError,
  deps: ProfileNormalizeDeps,
): RuleTarget {
  let name: string | undefined = entry.name;
  let enabled = true;
  let valid = true;
  if (entry.type === 'aggregate') {
    const aggregate = deps.readAggregateRow(entry.id);
    if (!aggregate) {
      addError(`rules.${index}.id`, `规则聚合 #${entry.id} 不存在`);
      valid = false;
    } else if (
      aggregate.kind !== 'rules' ||
      normalizeRuleType(aggregate.config?.ruleType) !== RULE_TYPE_PROXY
    ) {
      addError(`rules.${index}.id`, `「${aggregate.name}」不是代理规则聚合`);
      valid = false;
    } else {
      name = aggregate.name;
      enabled = Boolean(aggregate.enabled);
      return { name, enabled, expired: isAggregateExpired(aggregate.expiresAt), valid };
    }
  } else {
    const resource = deps.findResourceById(entry.id);
    if (!resource) {
      addError(`rules.${index}.id`, `规则资源 #${entry.id} 不存在`);
      valid = false;
    } else if (
      resource.kind !== 'rules' ||
      normalizeRuleType(resource.ruleType) !== RULE_TYPE_PROXY
    ) {
      addError(`rules.${index}.id`, `「${resource.name}」不是代理规则资源`);
      valid = false;
    } else {
      name = resource.name;
      enabled = Boolean(resource.enabled);
    }
  }
  return { name, enabled, valid };
}

export function normalizeRules(
  rawRules: unknown,
  { addError, addWarning }: ProfileReporter,
  deps: ProfileNormalizeDeps,
): ProfileRule[] {
  const rules: ProfileRule[] = [];
  const ruleKeys = new Set<string>();
  if (rawRules !== undefined && rawRules !== null) {
    if (!Array.isArray(rawRules)) {
      addError('rules', '规则集列表格式不正确');
    } else {
      if (rawRules.length > PROFILE_LIMITS.rules) {
        addError('rules', `规则集最多 ${PROFILE_LIMITS.rules} 个`);
      }
      rawRules.slice(0, PROFILE_LIMITS.rules).forEach((item: unknown, index) => {
        const entry = parseRuleEntry(item);
        if (!Number.isInteger(entry.id) || entry.id <= 0) {
          addError(`rules.${index}.id`, '规则集引用无效');
          return;
        }
        const key = `${entry.type}:${entry.id}`;
        if (ruleKeys.has(key)) {
          addWarning(`规则集 #${entry.id} 重复，已忽略`);
          return;
        }
        ruleKeys.add(key);

        const { name, enabled, expired, valid } = resolveRuleTarget(entry, index, addError, deps);
        if (!valid) return;
        if (expired) {
          addWarning(`规则集「${name}」已到期，生成时会跳过`);
        } else if (!enabled) {
          addWarning(`规则集「${name}」停用，生成时会跳过`);
        }
        rules.push({
          type: entry.type,
          id: entry.id,
          name,
          interval: entry.interval,
        });
      });
    }
  }
  return rules;
}
