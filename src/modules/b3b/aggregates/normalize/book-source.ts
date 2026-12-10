/*
 * 书源订阅（book_source）归一化分支（S4-3 从 src/aggregates.js 搬移）：
 * mode / resourceIds / healthFilter 按字段回落 existing.config（仅 existing 同为 book_source）。
 */
import { LEGADO_BOOK_SOURCE_KIND } from '../../../legado/core/index.js';
import type {
  AggregateNormalizeInputLike,
  ExistingAggregateLike,
  NormalizeContext,
} from './common.js';

function collectBookSources(
  mode: string,
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  sourceConfig: Record<string, unknown>,
  ctx: NormalizeContext,
): number[] {
  const { errors, warnings } = ctx;
  const resourceIds: number[] = [];
  if (mode === 'all') {
    // 自动模式不需要预先勾选：公开链接生成时动态读取全部书源合集。
    if (!ctx.deps.listResourcesByKind(LEGADO_BOOK_SOURCE_KIND).length) {
      warnings.push('当前还没有书源合集，添加后会自动加入订阅');
    }
  } else {
    const rawIds =
      input.resourceIds ??
      sourceConfig.resourceIds ??
      (existing?.kind === 'book_source' ? existing.config?.resourceIds : []);
    if (!Array.isArray(rawIds)) errors.push('书源合集列表格式不正确');
    const seenSources = new Set<number>();
    for (const raw of Array.isArray(rawIds) ? rawIds : []) {
      const id = Number(raw);
      if (!Number.isInteger(id) || id <= 0 || seenSources.has(id)) continue;
      seenSources.add(id);
      const resource = ctx.deps.findResourceById(id);
      if (!resource) {
        warnings.push(`书源合集 #${id} 不存在，已忽略`);
        continue;
      }
      if (resource.kind !== LEGADO_BOOK_SOURCE_KIND) {
        warnings.push(`「${resource.name}」不是书源合集，已忽略`);
        continue;
      }
      if (!resource.enabled) {
        warnings.push(`「${resource.name}」停用，暂不参与聚合`);
      }
      resourceIds.push(id);
    }
    if (!resourceIds.length) errors.push('请至少选择一个书源合集');
  }
  return resourceIds;
}

function resolveHealthFilter(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  sourceConfig: Record<string, unknown>,
  warnings: string[],
): string {
  const rawHealthFilter =
    input.healthFilter ??
    sourceConfig.healthFilter ??
    (existing?.kind === 'book_source' ? existing.config?.healthFilter : undefined);
  const healthFilter = rawHealthFilter === 'reachable' ? 'reachable' : 'all';
  if (
    rawHealthFilter !== undefined &&
    rawHealthFilter !== 'all' &&
    rawHealthFilter !== 'reachable'
  ) {
    warnings.push('健康过滤参数不合法，已使用「全部书源」');
  }
  return healthFilter;
}

export function normalizeBookSource(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  ctx: NormalizeContext,
): void {
  const { errors, warnings } = ctx;
  const rawConfig = input.config ?? {};
  if (rawConfig && (typeof rawConfig !== 'object' || Array.isArray(rawConfig))) {
    errors.push('书源订阅配置格式不正确');
  }
  const sourceConfig: Record<string, unknown> =
    rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig) ? rawConfig : {};
  const rawMode =
    input.mode ??
    sourceConfig.mode ??
    (existing?.kind === 'book_source' ? existing.config?.mode : undefined);
  const mode = rawMode === 'all' ? 'all' : 'selected';
  if (rawMode !== undefined && rawMode !== 'all' && rawMode !== 'selected') {
    warnings.push('书源订阅成员模式不合法，已使用手动选择');
  }
  const resourceIds = collectBookSources(mode, input, existing, sourceConfig, ctx);
  const healthFilter = resolveHealthFilter(input, existing, sourceConfig, warnings);

  ctx.collection = '';
  ctx.ruleIds = [];
  ctx.rulePolicies = {};
  ctx.options = {};
  ctx.config = { mode, resourceIds, healthFilter };
}
