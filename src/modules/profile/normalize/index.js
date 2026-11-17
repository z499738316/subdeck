import { reportGroupCycle } from './cycles.js';
import { normalizeRules, normalizeSubscriptions } from './entries.js';
import { buildGroupShells, outputGroups, resolveGroupMembers } from './groups.js';
import { normalizeFinal, normalizeSettings } from './settings.js';

/**
 * 归一化整包配置。所有错误通过 options.errors / options.fieldErrors 返回，
 * 调用方决定是否 400；读取旧数据时使用 strict=false 静默降级。
 * 产生顺序：订阅 → 规则集 → 策略组外壳 → 成员 → 环 → 设置 → 最终规则。
 */
export function normalizeProfileConfig(
  rawConfig = {},
  { previous = null, strict = true, warnings = [], errors = [], fieldErrors = [] } = {},
) {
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
  const subscriptions = normalizeSubscriptions(rawSubscriptions, reporter);

  /* 规则集 */
  const rawRules = raw.rules !== undefined ? raw.rules : before.rules;
  const rules = normalizeRules(rawRules, reporter);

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
