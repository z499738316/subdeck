/*
 * TVBox 聚合归一化分支（S4-3 从 src/aggregates.js 搬移）：
 * config 依次取 input.config → input.content → existing.config；本机源只告警不阻断。
 */
import type {
  AggregateNormalizeInputLike,
  ExistingAggregateLike,
  NormalizeContext,
} from './common.js';

interface TvboxConfigLike {
  customResourceIds?: unknown[];
  [key: string]: unknown;
}

function warnTvboxCustomResources(
  config: TvboxConfigLike,
  warnings: string[],
  ctx: NormalizeContext,
): void {
  for (const id of config.customResourceIds || []) {
    const resource = ctx.deps.findResourceById(id);
    if (!resource) {
      warnings.push(`TVBox 源 #${id} 不存在`);
    } else if (resource.kind !== 'tvbox_json') {
      warnings.push(`「${resource.name}」不是 TVBox 源`);
    } else if (!resource.enabled) {
      warnings.push(`TVBox 源「${resource.name}」停用，暂不参与聚合`);
    }
  }
}

function isConfigObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

const TVBOX_OPTION_KEYS = ['cacheTtl', 'dedupe', 'tagNames'];
const TVBOX_CUSTOM_KEYS = [
  'sites',
  'lives',
  'parses',
  'rules',
  'doh',
  'ads',
  'proxy',
  'flags',
  'spider',
  'urls',
];

function safeFieldKey(key: string): string {
  return key.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 80); // eslint-disable-line no-control-regex -- 字段路径剥离控制字符
}

function validateSubmittedTvboxConfig(
  config: Record<string, unknown>,
  errors: string[],
  fieldErrors: NormalizeContext['fieldErrors'],
): void {
  if (Object.hasOwn(config, 'options')) {
    const options = config.options;
    if (!isConfigObject(options)) {
      errors.push('TVBox options 必须是一个对象');
      fieldErrors.push({ field: 'config.options', message: 'options 必须是一个对象' });
    } else {
      for (const key of Object.keys(options)) {
        if (TVBOX_OPTION_KEYS.includes(key)) continue;
        errors.push('TVBox options 包含不支持的字段');
        fieldErrors.push({
          field: `config.options.${safeFieldKey(key)}`,
          message: '不支持的配置字段',
        });
      }
    }
  }
  if (Object.hasOwn(config, 'custom') && isConfigObject(config.custom)) {
    for (const key of Object.keys(config.custom)) {
      if (TVBOX_CUSTOM_KEYS.includes(key)) continue;
      errors.push('TVBox custom 包含不支持的字段');
      fieldErrors.push({
        field: `config.custom.${safeFieldKey(key)}`,
        message: '不支持的配置字段',
      });
    }
  }
}

function mergeTvboxConfig(
  submitted: Record<string, unknown>,
  existingConfig: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...existingConfig };
  for (const key of ['sources', 'customResourceIds', 'custom']) {
    if (Object.hasOwn(submitted, key)) merged[key] = submitted[key];
  }
  if (Object.hasOwn(submitted, 'options')) {
    const submittedOptions = submitted.options;
    const baseOptions = isConfigObject(existingConfig.options) ? existingConfig.options : {};
    merged.options = isConfigObject(submittedOptions)
      ? { ...baseOptions, ...submittedOptions }
      : submittedOptions;
  }
  return merged;
}

export function normalizeTvbox(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  ctx: NormalizeContext,
): void {
  const { errors, warnings, fieldErrors } = ctx;
  const existingConfig = isConfigObject(existing?.config) ? existing.config : {};
  let rawConfig: unknown;
  if (input.config !== undefined && input.config !== null) {
    if (typeof input.config === 'string') {
      try {
        rawConfig = JSON.parse(input.config);
      } catch (err) {
        const error = err as { message?: string } | null | undefined;
        errors.push(`TVBox 聚合配置不是合法 JSON：${error?.message}`);
        fieldErrors.push({ field: 'config', message: 'TVBox 聚合配置不是合法 JSON' });
        rawConfig = {};
      }
    } else {
      rawConfig = input.config;
    }
    if (isConfigObject(rawConfig)) validateSubmittedTvboxConfig(rawConfig, errors, fieldErrors);
    if (isConfigObject(rawConfig) && existing) {
      rawConfig = mergeTvboxConfig(rawConfig, existingConfig);
    }
  } else if (input.content !== undefined && input.content !== null) {
    rawConfig = input.content;
    if (typeof rawConfig === 'string') {
      try {
        rawConfig = JSON.parse(rawConfig);
      } catch (err) {
        const error = err as { message?: string } | null | undefined;
        errors.push(`TVBox 聚合配置不是合法 JSON：${error?.message}`);
        fieldErrors.push({ field: 'config', message: 'TVBox 聚合配置不是合法 JSON' });
        rawConfig = {};
      }
    }
    if (isConfigObject(rawConfig)) validateSubmittedTvboxConfig(rawConfig, errors, fieldErrors);
  } else {
    rawConfig = existing ? existingConfig : {};
  }
  if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
    errors.push('TVBox 聚合配置必须是一个 JSON 对象');
    fieldErrors.push({ field: 'config', message: 'TVBox 聚合配置必须是一个 JSON 对象' });
    rawConfig = {};
  }
  const parsed = ctx.deps.normalizeTvboxSpec(rawConfig);
  errors.push(...parsed.errors);
  warnings.push(...parsed.warnings);
  ctx.config = parsed.value || {};
  warnTvboxCustomResources(ctx.config, warnings, ctx);
  ctx.ruleIds = [];
  ctx.rulePolicies = {};
  ctx.options = {};
  ctx.collection = existing?.collection || '';
}
