import { stableStringify } from './sites.js';
import type { PreparedSource } from './sites.js';
import type { TvboxSpecOptions } from '../normalize/spec.js';

/*
 * TVBox 配置的顶层字段合并（S4-11 自 src/tvbox.js 原样移出）。公开入口是
 * src/tvbox.js 经 CONFIG_DEPS 注入（buildTvboxConfig 的 finishConfig）。
 */

export type TopLevelResult = {
  config: Record<string, unknown>;
  stats: Record<string, number>;
  conflicts: Record<string, number>;
};

type FieldResult = { values: unknown[]; conflicts: number };

function urlOrValue(item: unknown): string {
  if (item && typeof item === 'object' && 'url' in item && item.url) return `url:${item.url}`;
  return `value:${stableStringify(item)}`;
}

function collectField(
  preparedSources: PreparedSource[],
  field: string,
  keyOf: (item: unknown) => string,
  warnings: string[],
): FieldResult {
  const values: unknown[] = [];
  const seen = new Map<string, unknown>();
  let conflicts = 0;
  let invalid = 0;
  for (const source of preparedSources) {
    const list = source.config[field];
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      invalid += 1;
      continue;
    }
    for (const item of list) {
      const key = keyOf(item);
      if (seen.has(key)) {
        if (stableStringify(seen.get(key)) !== stableStringify(item)) conflicts += 1;
        continue;
      }
      seen.set(key, item);
      values.push(structuredClone(item));
    }
  }
  if (invalid) warnings.push(`${field} 中有 ${invalid} 个源使用了非数组值，已跳过`);
  if (conflicts) {
    warnings.push(`${field} 中有 ${conflicts} 条同名或同 URL 但内容不同的条目，已保留第一个`);
  }
  return { values, conflicts };
}

function collectTopLevelFields(preparedSources: PreparedSource[], warnings: string[]) {
  return {
    lives: collectField(preparedSources, 'lives', (item) => stableStringify(item), warnings),
    parses: collectField(preparedSources, 'parses', urlOrValue, warnings),
    rules: collectField(
      preparedSources,
      'rules',
      (item) =>
        item && typeof item === 'object' && 'name' in item && item.name
          ? `name:${item.name}`
          : `value:${stableStringify(item)}`,
      warnings,
    ),
    doh: collectField(preparedSources, 'doh', urlOrValue, warnings),
    ads: collectField(preparedSources, 'ads', (item) => stableStringify(item), warnings),
    proxy: collectField(preparedSources, 'proxy', (item) => stableStringify(item), warnings),
    flags: collectField(preparedSources, 'flags', (item) => stableStringify(item), warnings),
  };
}

function mergeTopLevel(
  preparedSources: PreparedSource[],
  mergedSites: Record<string, unknown>[],
  options: TvboxSpecOptions,
  warnings: string[],
): TopLevelResult {
  const primary = preparedSources[0].config;
  const output = structuredClone(primary);
  output.sites = mergedSites;

  const fields = collectTopLevelFields(preparedSources, warnings);

  const fieldCounts: Record<string, number> = {};
  const conflicts: Record<string, number> = {};
  for (const [field, result] of Object.entries(fields)) {
    fieldCounts[field] = result.values.length;
    if (result.conflicts) conflicts[field] = result.conflicts;
    if (result.values.length || primary[field] !== undefined) {
      output[field] = result.values;
    }
  }

  const skipFields = new Set([
    'sites',
    'lives',
    'parses',
    'rules',
    'doh',
    'ads',
    'proxy',
    'flags',
    'urls',
  ]);
  for (const source of preparedSources.slice(1)) {
    for (const [key, value] of Object.entries(source.config)) {
      if (skipFields.has(key)) continue;
      if (output[key] === undefined || output[key] === null || output[key] === '') {
        output[key] = structuredClone(value);
      }
    }
  }

  if (!output.spider) {
    for (const source of preparedSources) {
      if (source.config.spider) {
        output.spider = source.config.spider;
        break;
      }
    }
  }

  return { config: output, stats: fieldCounts, conflicts };
}

export { mergeTopLevel };
