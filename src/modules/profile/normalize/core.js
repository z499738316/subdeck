/*
 * 整包配置归一化（纯实现）：deps 提供 findResourceById / isSubscriptionEnabled /
 * readAggregateRow。旧 wrapper（./index.js）注入旧 db 实现，签名不变。
 */
import { reportGroupCycle } from './cycles.js';
import { normalizeRules, normalizeSubscriptions } from './entries.js';
import { buildGroupShells, resolveGroupMembers, outputGroups } from './groups.js';
import { normalizeFinal, normalizeSettings } from './settings.js';

export function normalizeProfileConfigCore(
  rawConfig = {},
  { previous = null, strict = true, warnings = [], errors = [], fieldErrors = [] } = {},
  deps = null,
) {
  if (!deps) throw new Error('normalizeProfileConfigCore 需要 deps');
  const raw =
    rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig) ? rawConfig : {};
  const before =
    previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : {};

  const addError = (field, message) => {
    if (strict) {
      errors.push(message);
      fieldErrors.push({ field, message });
    }
  };
  const addWarning = (message) => {
    if (strict) warnings.push(message);
  };
  const reporter = { addError, addWarning };

  /* 订阅 */
  const rawSubscriptions =
    raw.subscriptions !== undefined ? raw.subscriptions : before.subscriptions;
  const subscriptions = normalizeSubscriptions(rawSubscriptions, reporter, deps);

  /* 规则集 */
  const rawRules = raw.rules !== undefined ? raw.rules : before.rules;
  const rules = normalizeRules(rawRules, reporter, deps);

  /* 策略组：先建立名称表，再解析成员引用与环。 */
  const rawGroups = raw.groups !== undefined ? raw.groups : before.groups;
  const { groupShells, groupIndexByName } = buildGroupShells(rawGroups, reporter);
  const groupNames = new Set(groupShells.map((group) => group.name));
  const subscriptionNameSet = new Set(subscriptions.map((item) => item.name));
  resolveGroupMembers(groupShells, { groupNames, subscriptionNameSet }, reporter);
  reportGroupCycle(groupShells, groupIndexByName, { errors, fieldErrors });

  /* 设置与最终规则 */
  const normalizedSettings = normalizeSettings(raw, before, reporter);
  const rawFinal = raw.final !== undefined ? raw.final : before.final;
  const final = normalizeFinal(rawFinal, groupNames, reporter);

  return {
    config: {
      subscriptions,
      rules,
      groups: outputGroups(groupShells),
      settings: normalizedSettings,
      final,
    },
  };
}
