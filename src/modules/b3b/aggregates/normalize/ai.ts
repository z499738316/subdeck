/*
 * AI 聚合归一化分支（2.6.0，目标到模型行；2026-12-22 方案 B 加 mapping 维度）。
 *
 * 新写入只接受/产出 `{ mode, targets, budget? }`：
 * - 目标身份 resourceId + 上游 model + type + mapping（对外名）在聚合内唯一，
 *   必须唯一定位模型行且 mapping 命中该行 mappings（422 指明目标序号与原因，
 *   不自动补全、不自动展开）；
 * - 目标池覆盖全部模型类型；旧 scene 只按旧键读取并忽略，不参与校验/路由/展示；
 * - 旧 payload（无 targets、有 modelIds）按 §4 一次性派生 targets（每个对外名
 *   一条），只写新键；已有聚合保存时旧键原值原样保留（只读、不更新）；
 * - 旧聚合零目标 → `请至少添加一个目标`，需人工添加。
 * 资源对象只在局部读取 name / kind / enabled / ai.auth / ai.hasKey，不进入返回值。
 */
import { normalizeAiBudget } from '../../../../shared/ai/budget-config.js';
import { isPlainObject } from '../../../../shared/object.js';
import {
  deriveTargetsFromLegacyConfig,
  isAiAggregateMode,
  legacyAiConfigKeys,
  normalizeAiAggregateMode,
  normalizeTarget,
  resolveTargetRow,
  targetKeyOf,
} from '../../../../shared/ai/aggregate-targets.js';
import type {
  AggregateNormalizeInputLike,
  ExistingAggregateLike,
  NormalizeContext,
  ResourceLike,
} from './common.js';

type AiTarget = ReturnType<typeof normalizeTarget>['target'];

interface NormalizeDeps {
  findResourceById(id: unknown): ResourceLike | null;
}

/** 越过 shared/ai 的只读目标解析边界：null→undefined 与该模块的读取口径等价。 */
function targetResourceOf(resource: ResourceLike | null | undefined) {
  if (!resource) return resource;
  return {
    kind: resource.kind,
    id: resource.id,
    ai: resource.ai ?? undefined,
  };
}

const AI_CONFIG_KEYS = [
  'mode',
  'targets',
  'budget',
  'modelIds',
  'strategy',
  'failover',
  'modelWeights',
] as const;
const AI_TARGET_KEYS = ['resourceId', 'model', 'type', 'mapping', 'priority', 'weight'];

function safeTargetField(key: string): string {
  return key.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 80); // eslint-disable-line no-control-regex -- 字段路径剥离控制字符
}

function validateSubmittedTargets(
  targets: unknown[],
  prefix: string,
  errors: string[],
  fieldErrors: NormalizeContext['fieldErrors'],
): void {
  targets.forEach((raw, index) => {
    if (!isPlainObject(raw)) return;
    for (const key of Object.keys(raw)) {
      if (AI_TARGET_KEYS.includes(key)) continue;
      errors.push('AI 目标包含不支持的字段');
      fieldErrors.push({
        field: `${prefix}.${index}.${safeTargetField(key)}`,
        message: '不支持的配置字段',
      });
    }
  });
}

function readAiSourceConfig(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  errors: string[],
  fieldErrors: NormalizeContext['fieldErrors'],
): Record<string, unknown> {
  const rawConfig = input.config;
  if (rawConfig !== undefined && rawConfig !== null && !isPlainObject(rawConfig)) {
    errors.push('AI 聚合配置格式不正确');
    fieldErrors.push({ field: 'config', message: 'AI 聚合配置格式不正确' });
    return existing?.kind === 'ai' && isPlainObject(existing.config) ? existing.config : {};
  }
  const existingConfig =
    existing?.kind === 'ai' && isPlainObject(existing.config) ? existing.config : {};
  if (isPlainObject(rawConfig)) {
    const merged: Record<string, unknown> = { ...existingConfig };
    for (const key of AI_CONFIG_KEYS) {
      if (Object.hasOwn(rawConfig, key)) merged[key] = rawConfig[key];
    }
    return merged;
  }
  return existingConfig;
}

function legacyIdsOf(
  input: AggregateNormalizeInputLike,
  sourceConfig: Record<string, unknown>,
  existing: ExistingAggregateLike | null,
): { invalid: boolean; ids: unknown[] } {
  const rawIds =
    input.modelIds ??
    sourceConfig.modelIds ??
    (existing?.kind === 'ai' ? existing.config?.modelIds : []);
  if (rawIds !== undefined && !Array.isArray(rawIds)) return { invalid: true, ids: [] };
  return { invalid: false, ids: Array.isArray(rawIds) ? rawIds : [] };
}

const TARGET_REASON_LABELS: Readonly<Record<string, string>> = {
  'resource-missing': '资源不存在或不是 AI 模型',
  'row-missing': '模型行不存在或类型不匹配',
  ambiguous: '存在多条同模型同类型行，无法唯一定位',
  'mapping-missing': '缺少对外名',
  'mapping-invalid': '对外名不存在于该模型行',
};

function targetInvalidMessage(index: number, reasons: string[]): string {
  const text = reasons.map((reason) => TARGET_REASON_LABELS[reason] || reason).join('，');
  return `目标 #${index + 1} 已失效，请移除或修复${text ? `（${text}）` : ''}`;
}

function collectTargetWarnings(targets: AiTarget[], warnings: string[], deps: NormalizeDeps): void {
  const resourceWarned = new Set<unknown>();
  const disabledRowWarned = new Set<string>();
  let enabledTargets = 0;
  for (const target of targets) {
    const resource = deps.findResourceById(target.resourceId);
    const resolved = resolveTargetRow(target, targetResourceOf(resource));
    if (!resolved.ok) continue;
    if (!resource || !resolved.row) continue;
    if (!resource.enabled) {
      if (!resourceWarned.has(resource.id)) {
        resourceWarned.add(resource.id);
        warnings.push(`「${resource.name}」停用，请求时会跳过`);
      }
      continue;
    }
    if (!resolved.row.enabled) {
      const key = targetKeyOf(target);
      if (!disabledRowWarned.has(key)) {
        disabledRowWarned.add(key);
        warnings.push(`「${resource.name} · ${resolved.row.model}」停用，请求时会跳过`);
      }
      continue;
    }
    if (resource.ai?.auth !== 'none' && !resource.ai?.hasKey) {
      if (!resourceWarned.has(resource.id)) {
        resourceWarned.add(resource.id);
        warnings.push(`「${resource.name}」还没有配置 API Key，请求时会跳过`);
      }
      continue;
    }
    enabledTargets += 1;
  }
  if (targets.length && !enabledTargets) {
    warnings.push('全部目标当前不可用，请求时会返回 503');
  }
}

/**
 * 校验/归一 targets。返回 { targets, errors }；errors 顺序与输入顺序一致。
 * 结构性失效目标不进入 targets（保存前必须移除或修复）。
 * 主备下 priority/weight 界面隐藏：非法值不产生阻断错误，静默归一到默认 10。
 */
function normalizeNewTargets(
  rawTargets: unknown[],
  mode: unknown,
  errors: string[],
  warnings: string[],
  deps: NormalizeDeps,
): AiTarget[] {
  const targets: AiTarget[] = [];
  const seen = new Set<string>();
  rawTargets.forEach((raw, index) => {
    const { target, errors: fieldErrors, reasons } = normalizeTarget(raw, { mode });
    errors.push(...fieldErrors);
    if (reasons.length) {
      errors.push(targetInvalidMessage(index, reasons));
      return;
    }
    const key = targetKeyOf(target);
    if (seen.has(key)) {
      errors.push('同一目标不能重复添加');
      return;
    }
    const resource = deps.findResourceById(target.resourceId);
    const resolved = resolveTargetRow(target, targetResourceOf(resource));
    if (!resolved.ok) {
      errors.push(targetInvalidMessage(index, [resolved.reason ?? '']));
      return;
    }
    seen.add(key);
    targets.push(target);
  });
  if (targets.length) collectTargetWarnings(targets, warnings, deps);
  return targets;
}

function resolveMode(
  input: AggregateNormalizeInputLike,
  sourceConfig: Record<string, unknown>,
  fallback: string,
  errors: string[],
): unknown {
  const rawMode = input.mode ?? sourceConfig.mode ?? fallback;
  if (rawMode === undefined || rawMode === null || rawMode === '') return 'primary_backup';
  if (!isAiAggregateMode(rawMode)) {
    errors.push('聚合模式不合法');
    return 'primary_backup';
  }
  return rawMode;
}

// D8：预算未提交时保留已有配置；提交空对象视为清空。
function resolveAiBudget(
  existing: ExistingAggregateLike | null,
  sourceConfig: Record<string, unknown>,
  errors: string[],
): unknown {
  let budget = existing?.kind === 'ai' ? existing.config?.budget || null : null;
  if (sourceConfig.budget !== undefined) {
    if (
      sourceConfig.budget === null ||
      sourceConfig.budget === '' ||
      (isPlainObject(sourceConfig.budget) && Object.keys(sourceConfig.budget).length === 0)
    ) {
      budget = null;
    } else if (!isPlainObject(sourceConfig.budget)) {
      errors.push('预算配置格式不正确');
    } else {
      const budgetResult = normalizeAiBudget(sourceConfig.budget);
      errors.push(...budgetResult.errors);
      budget = budgetResult.value;
    }
  }
  return budget;
}

function legacyTargetsPath(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  sourceConfig: Record<string, unknown>,
  errors: string[],
  warnings: string[],
  deps: NormalizeDeps,
): { mode: string; targets: AiTarget[] } {
  const ids = legacyIdsOf(input, sourceConfig, existing);
  const derived = deriveTargetsFromLegacyConfig(
    { ...sourceConfig, modelIds: ids.ids },
    (id: number) => targetResourceOf(deps.findResourceById(id)),
  );
  if (!derived.targets.length) {
    errors.push('请至少添加一个目标');
    return { mode: derived.mode, targets: [] };
  }
  collectTargetWarnings(derived.targets, warnings, deps);
  return { mode: derived.mode, targets: derived.targets };
}

export function normalizeAi(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  ctx: NormalizeContext,
): void {
  const { errors, warnings, deps, fieldErrors } = ctx;
  const sourceConfig = readAiSourceConfig(input, existing, errors, fieldErrors);
  const explicitTargets =
    input.targets !== undefined
      ? input.targets
      : isPlainObject(input.config) && Object.hasOwn(input.config, 'targets')
        ? input.config.targets
        : undefined;
  const targetsPrefix = input.targets !== undefined ? 'targets' : 'config.targets';
  if (explicitTargets !== undefined && !Array.isArray(explicitTargets)) {
    errors.push('AI 目标列表格式不正确');
    fieldErrors.push({ field: targetsPrefix, message: 'targets 必须是数组' });
  }
  if (Array.isArray(explicitTargets)) {
    validateSubmittedTargets(explicitTargets, targetsPrefix, errors, fieldErrors);
  }
  const submittedTargets = input.targets ?? sourceConfig.targets;
  let mode: unknown;
  let targets: AiTarget[];
  if (Array.isArray(submittedTargets)) {
    mode = resolveMode(input, sourceConfig, 'primary_backup', errors);
    if (!submittedTargets.length) {
      errors.push('请至少添加一个目标');
      targets = [];
    } else {
      targets = normalizeNewTargets(submittedTargets, mode, errors, warnings, deps);
    }
  } else {
    // 旧 payload（无 targets、有 modelIds）：一次性派生；零目标必须人工添加。
    const legacy = legacyTargetsPath(input, existing, sourceConfig, errors, warnings, deps);
    mode = legacy.mode;
    targets = legacy.targets;
  }
  const budget = resolveAiBudget(existing, sourceConfig, errors);
  ctx.collection = '';
  ctx.ruleIds = [];
  ctx.rulePolicies = {};
  ctx.options = {};
  ctx.config = {
    mode: normalizeAiAggregateMode(mode),
    targets,
    ...(budget ? { budget } : {}),
    // 已有聚合的旧键原值保留（只读、不更新）；新建聚合不写旧键。
    ...(existing?.kind === 'ai' ? legacyAiConfigKeys(existing.config) : {}),
  };
  // 访问密钥与上游 API Key 分开；AI 聚合必须鉴权，未填写时自动生成。
  if (!ctx.accessToken) {
    ctx.accessToken = deps.generateAccessToken();
    warnings.push('AI 聚合必须启用访问密钥，已自动生成');
  }
}
