/*
 * 文件聚合（kind=file）归一化分支：config.format 决定可选资源 kind 与公开后缀，
 * config.resourceIds 保存选择顺序（去重、保序、非空、同格式）。
 *
 * 创建后格式不可变更，与聚合 kind 锁定同一口径；重复 id 直接拒绝，
 * 避免不同入口对“静默去重”理解不一致。停用资源允许保留在成员里（生成时跳过）。
 */
import { FILE_FORMATS } from './constants.js';
import type {
  AggregateNormalizeInputLike,
  ExistingAggregateLike,
  NormalizeContext,
} from './common.js';

export const FILE_FORMAT_RESOURCE_KIND: Readonly<Record<string, string>> = {
  opml: 'opml',
  raw: 'raw',
};

export const FILE_FORMAT_LABELS: Readonly<Record<string, string>> = {
  opml: 'OPML',
  raw: 'raw',
};

function fileFormatError(ctx: NormalizeContext, message: string): void {
  ctx.errors.push(message);
  ctx.fieldErrors.push({ field: 'config.format', message });
}

function resolveFormat(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  ctx: NormalizeContext,
): string {
  const inputConfig: Record<string, unknown> =
    input.config && typeof input.config === 'object' ? input.config : {};
  const existingFormat = existing?.kind === 'file' ? existing.config?.format : '';
  if (existingFormat !== undefined && FILE_FORMATS.has(existingFormat)) {
    const submitted = inputConfig.format ?? input.format;
    if (submitted !== undefined && String(submitted) !== existingFormat) {
      fileFormatError(ctx, '文件格式创建后不可更改');
    }
    return existingFormat;
  }
  const raw = String(inputConfig.format ?? input.format ?? '')
    .trim()
    .toLowerCase();
  if (!FILE_FORMATS.has(raw)) {
    fileFormatError(ctx, '文件格式无效，请选择 OPML 或 raw');
    return '';
  }
  return raw;
}

function readIds(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
): unknown[] | null {
  const inputConfig: Record<string, unknown> =
    input.config && typeof input.config === 'object' ? input.config : {};
  const rawIds =
    inputConfig.resourceIds ??
    input.resourceIds ??
    (existing?.kind === 'file' ? existing.config?.resourceIds : []);
  return Array.isArray(rawIds) ? rawIds : null;
}

function collectResourceIds(
  rawIds: unknown[] | null,
  format: string,
  ctx: NormalizeContext,
): number[] {
  const { errors, fieldErrors } = ctx;
  if (rawIds === null) {
    errors.push('文件资源列表格式不正确');
    fieldErrors.push({ field: 'config.resourceIds', message: '文件资源列表格式不正确' });
    return [];
  }
  const expectedKind = FILE_FORMAT_RESOURCE_KIND[format];
  const formatLabel = FILE_FORMAT_LABELS[format] || format;
  const seen = new Set<number>();
  const resourceIds: number[] = [];
  for (const raw of rawIds) {
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0) continue;
    if (seen.has(id)) {
      errors.push('资源不能重复选择。');
      fieldErrors.push({ field: 'config.resourceIds', message: '资源不能重复选择。' });
      continue;
    }
    seen.add(id);
    const resource = ctx.deps.findResourceById(id);
    if (!resource) {
      const message = `文件资源 #${id} 不存在`;
      errors.push(message);
      fieldErrors.push({ field: 'config.resourceIds', index: id, message });
      continue;
    }
    if (!expectedKind || resource.kind !== expectedKind) {
      const message = `「${resource.name}」不是 ${formatLabel} 资源，不能加入文件聚合`;
      errors.push(message);
      fieldErrors.push({ field: 'config.resourceIds', index: id, message });
      continue;
    }
    resourceIds.push(id);
  }
  if (!resourceIds.length && !errors.length) {
    const message = format === 'opml' ? '请至少选择一个 OPML 资源' : '请至少选择一个 raw 资源';
    errors.push(message);
    fieldErrors.push({ field: 'config.resourceIds', message });
  }
  return resourceIds;
}

export function normalizeFile(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  ctx: NormalizeContext,
): void {
  const format = resolveFormat(input, existing, ctx);
  const rawIds = readIds(input, existing);
  const resourceIds = collectResourceIds(rawIds, format, ctx);
  ctx.collection = '';
  ctx.ruleIds = [];
  ctx.rulePolicies = {};
  ctx.options = {};
  ctx.config = { format, resourceIds };
}
