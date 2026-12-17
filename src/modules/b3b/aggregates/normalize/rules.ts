/*
 * 规则聚合（rules）归一化分支（S4-3 从 src/aggregates.js 搬移）：
 * 子类型创建后不可变；config 只取 input.config（不回落 existing.config）；
 * ruleIds 过滤/去重并逐个检查资源。
 */
import {
  RULE_TYPES,
  RULE_TYPE_PROXY,
  legadoRuleLabel,
  normalizeRuleType,
} from '../../../legado/rules/index.js';
import { DEFAULT_RULES_AGGREGATE_CONFIG } from './constants.js';
import type {
  AggregateNormalizeInputLike,
  ExistingAggregateLike,
  NormalizeContext,
} from './common.js';

interface RulesConfig {
  ruleType: string;
  typeLabel: string;
  behavior: string;
  format: string;
}

function ruleFieldValue(args: {
  submittedConfig: Record<string, unknown>;
  existingConfig: Record<string, unknown>;
  key: 'behavior' | 'format';
  allowed: readonly unknown[];
  fallback: string;
  warnings: string[];
  warningText: string;
}): string {
  const submitted = Object.hasOwn(args.submittedConfig, args.key);
  const raw = submitted ? args.submittedConfig[args.key] : args.existingConfig[args.key];
  if (args.allowed.includes(String(raw))) return String(raw);
  if (submitted) {
    args.warnings.push(args.warningText);
    return args.fallback;
  }
  const existingValue = String(args.existingConfig[args.key]);
  return args.allowed.includes(existingValue) ? existingValue : args.fallback;
}

function readRulesConfig(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  ctx: NormalizeContext,
): RulesConfig {
  const { errors, warnings, fieldErrors } = ctx;
  const rawConfig = input.config;
  if (
    rawConfig !== undefined &&
    rawConfig !== null &&
    (typeof rawConfig !== 'object' || Array.isArray(rawConfig))
  ) {
    errors.push('规则聚合配置格式不正确');
    fieldErrors.push({ field: 'config', message: '规则聚合配置格式不正确' });
  }
  const submittedConfig: Record<string, unknown> =
    rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig) ? rawConfig : {};
  const existingConfig: Record<string, unknown> =
    existing?.config && typeof existing.config === 'object' && !Array.isArray(existing.config)
      ? existing.config
      : {};
  // 规则子类型创建后不可变更；旧聚合没有 ruleType，按代理规则处理。
  const ruleType: string = normalizeRuleType(
    existing ? existingConfig.ruleType : submittedConfig.ruleType,
  );
  if (
    !existing &&
    submittedConfig.ruleType !== undefined &&
    submittedConfig.ruleType !== null &&
    !RULE_TYPES.includes(String(submittedConfig.ruleType))
  ) {
    warnings.push('未知的规则子类型，已使用代理规则');
  }
  const typeLabel: string = legadoRuleLabel(ruleType);
  let behavior = DEFAULT_RULES_AGGREGATE_CONFIG.behavior;
  let format = DEFAULT_RULES_AGGREGATE_CONFIG.format;
  if (ruleType === RULE_TYPE_PROXY) {
    behavior = ruleFieldValue({
      submittedConfig,
      existingConfig,
      key: 'behavior',
      allowed: ctx.deps.BEHAVIORS,
      fallback: DEFAULT_RULES_AGGREGATE_CONFIG.behavior,
      warnings,
      warningText: '规则 behavior 不合法，已使用 classical',
    });
    format = ruleFieldValue({
      submittedConfig,
      existingConfig,
      key: 'format',
      allowed: ctx.deps.FORMATS,
      fallback: DEFAULT_RULES_AGGREGATE_CONFIG.format,
      warnings,
      warningText: '规则输出格式不合法，已使用 text',
    });
  }
  return { ruleType, typeLabel, behavior, format };
}

function collectRuleIds(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  ctx: NormalizeContext,
  { ruleType, typeLabel, behavior }: RulesConfig,
): number[] {
  const { errors, warnings } = ctx;
  const rawRuleIds = input.ruleIds ?? existing?.ruleIds ?? [];
  if (!Array.isArray(rawRuleIds)) errors.push('规则资源列表格式不正确');
  const seen = new Set<number>();
  const ruleIds: number[] = [];
  for (const raw of Array.isArray(rawRuleIds) ? rawRuleIds : []) {
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    const resource = ctx.deps.findResourceById(id);
    if (!resource) {
      warnings.push(`规则资源 #${id} 不存在，已忽略`);
      continue;
    }
    if (resource.kind !== 'rules') {
      warnings.push(`「${resource.name}」不是规则资源，已忽略`);
      continue;
    }
    if (resource.ruleType !== ruleType) {
      warnings.push(`「${resource.name}」不是${typeLabel}资源，已忽略`);
      continue;
    }
    if (!resource.enabled) {
      warnings.push(`「${resource.name}」停用，暂不参与聚合`);
    } else if (ruleType === RULE_TYPE_PROXY && resource.behavior !== behavior) {
      warnings.push(
        `「${resource.name}」的 behavior 为 ${resource.behavior}，与聚合输出 ${behavior} 不一致，生成时会跳过`,
      );
    }
    ruleIds.push(id);
  }
  if (!ruleIds.length) errors.push(`请至少选择一个${typeLabel}资源`);
  return ruleIds;
}

export function normalizeRules(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  ctx: NormalizeContext,
): void {
  const rulesConfig = readRulesConfig(input, existing, ctx);
  const { ruleType, behavior, format } = rulesConfig;
  ctx.ruleIds = collectRuleIds(input, existing, ctx, rulesConfig);
  ctx.rulePolicies = {};
  ctx.options = {};
  ctx.config = ruleType === RULE_TYPE_PROXY ? { ruleType, behavior, format } : { ruleType };
}
