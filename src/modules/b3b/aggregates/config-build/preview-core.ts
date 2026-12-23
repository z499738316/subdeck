/*
 * 聚合配置预览（纯实现）：所有读取/内容生成能力由 deps 注入。
 * deps：normalizeAggregateInput / buildRulesAggregateContent /
 * buildBookSourceAggregateContent / previewBookSourceHealthAggregate? /
 * previewTvboxAggregate / buildProfileContent / buildFileAggregateContent /
 * buildAggregateConfig / renderAggregateContent / findResourceById。
 * 旧 wrapper（./preview.js）注入旧 db/门面实现。
 */
import { HttpError } from '../../../../infra/errors.js';
import {
  resolveAggregateTargets,
  resolveTargetRow,
} from '../../../../shared/ai/aggregate-targets.js';
import { normalizeSubscriptionNames } from '../../subscription-id.js';
import type { ProfileContentResult } from '../../../profile/content/core.js';
import type { RulesContentResult } from './rules-content-core.js';
import type { FileAggregateResult } from './file-content-core.js';

interface NormalizeFieldError {
  field?: unknown;
  message?: unknown;
}

export interface NormalizedAggregateValue {
  id?: number;
  kind: string;
  slug: string;
  name: string;
  config: Record<string, unknown>;
  accessToken?: string | null;
  ruleIds?: unknown[];
  collection?: string;
  options?: Record<string, unknown>;
  updatedAt?: string;
  enabled?: unknown;
  [key: string]: unknown;
}

interface NormalizeResult {
  errors: string[];
  warnings: string[];
  fieldErrors?: NormalizeFieldError[];
  value: NormalizedAggregateValue;
}

interface PreviewResource {
  kind?: unknown;
  id?: unknown;
  name?: unknown;
  enabled?: unknown;
  ai?: { protocol?: unknown; hasKey?: unknown; auth?: unknown } | null;
}

interface BookSourcePreviewResult {
  content: unknown;
  contentType: unknown;
  stats: Record<string, unknown>;
  skipped: unknown[];
  warnings: string[];
}

interface HealthPreview {
  warnings?: string[];
}

interface TvboxPreview {
  content: unknown;
  warnings: string[];
  multiRepo?: boolean;
  [key: string]: unknown;
}

interface GeneratedAggregateConfig {
  content: unknown;
  stats: unknown;
}

export interface PreviewConfigDeps {
  normalizeAggregateInput(input: unknown): NormalizeResult;
  normalizeError?(
    errors: string[],
    fieldErrors: NormalizeFieldError[] | undefined,
    warnings: string[],
  ): unknown;
  buildRulesAggregateContent(aggregate: NormalizedAggregateValue): RulesContentResult;
  buildBookSourceAggregateContent(aggregate: NormalizedAggregateValue): BookSourcePreviewResult;
  previewBookSourceHealthAggregate?(input: {
    mode?: unknown;
    resourceIds?: unknown;
    healthFilter?: unknown;
  }): HealthPreview | null;
  previewTvboxAggregate(
    config: Record<string, unknown>,
    baseUrl: unknown,
    aggregate: NormalizedAggregateValue,
  ): TvboxPreview;
  buildProfileContent(
    aggregate: NormalizedAggregateValue,
    options: {
      baseUrl?: unknown;
      maskTokens: boolean;
      createLinks: boolean;
      existingSubscriptions?: Set<string> | null;
      allowSoftSkipped?: boolean;
    },
  ): ProfileContentResult;
  resolveExistingSubscriptions?(names: string[]): Promise<Set<string>>;
  buildFileAggregateContent(aggregate: NormalizedAggregateValue): FileAggregateResult;
  buildAggregateConfig(
    aggregate: NormalizedAggregateValue,
    deps: PreviewConfigDeps,
  ): Promise<GeneratedAggregateConfig>;
  renderAggregateContent(content: unknown, baseUrl: unknown): string;
  findResourceById(id: unknown): PreviewResource | null;
}

interface PreviewAiTarget {
  id: unknown;
  name: unknown;
  model: string;
  /** 方案 B：每个目标一个对外名；字段名保留数组形态以兼容预览 JSON 结构。 */
  mappings: string[];
  type: string;
  priority: number;
  weight: number;
  protocol: unknown;
  endpointTypes: unknown[];
  enabled: boolean;
  hasKey: boolean;
  auth: unknown;
}

function normalizeFailure(
  deps: PreviewConfigDeps,
  errors: string[],
  fieldErrors: NormalizeFieldError[] | undefined,
  warnings: string[],
): unknown {
  if (typeof deps.normalizeError === 'function') {
    return deps.normalizeError(errors, fieldErrors, warnings);
  }
  return new HttpError(400, errors[0], { errors });
}

function previewRulesConfig(
  value: NormalizedAggregateValue,
  warnings: string[],
  deps: PreviewConfigDeps,
) {
  const result = deps.buildRulesAggregateContent({
    ...value,
    id: 0,
    updatedAt: new Date().toISOString(),
  });
  return {
    kind: 'rules',
    ruleType: value.config.ruleType,
    content: result.content,
    contentType: result.contentType,
    stats: result.stats,
    skipped: result.skipped,
    warnings: [...warnings, ...result.warnings],
  };
}

function previewBookSourceConfig(
  value: NormalizedAggregateValue,
  warnings: string[],
  deps: PreviewConfigDeps,
) {
  let result: BookSourcePreviewResult;
  try {
    result = deps.buildBookSourceAggregateContent({
      ...value,
      id: 0,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    const error = err as { message?: string } | null | undefined;
    result = {
      content: '[]\n',
      contentType: 'application/json; charset=utf-8',
      stats: { resources: 0, bookSources: 0, duplicates: 0, skipped: 0 },
      skipped: [],
      warnings: [error?.message || '当前范围没有可用书源'],
    };
  }
  const health =
    typeof deps.previewBookSourceHealthAggregate === 'function'
      ? deps.previewBookSourceHealthAggregate({
          mode: value.config.mode,
          resourceIds: value.config.resourceIds,
          healthFilter: value.config.healthFilter,
        })
      : null;
  return {
    kind: 'book_source',
    content: result.content,
    contentType: result.contentType,
    stats: { ...result.stats, health },
    skipped: result.skipped,
    warnings: [...warnings, ...result.warnings, ...((health && health.warnings) || [])],
  };
}

/** 越过 shared/ai 的只读目标解析边界：null→undefined 与该模块的读取口径等价。 */
function targetResourceOf(resource: PreviewResource | null | undefined) {
  if (!resource) return resource;
  return {
    kind: resource.kind,
    id: resource.id,
    ai: resource.ai ?? undefined,
  };
}

function previewAiTargets(value: NormalizedAggregateValue, deps: PreviewConfigDeps) {
  const resolved = resolveAggregateTargets(value.config, (id: number) =>
    targetResourceOf(deps.findResourceById(id)),
  );
  const targets: PreviewAiTarget[] = [];
  for (const target of resolved.targets) {
    const resource = deps.findResourceById(target.resourceId);
    const hit = resolveTargetRow(target, targetResourceOf(resource));
    if (!hit.ok) continue;
    if (!resource || !hit.row) continue;
    targets.push({
      id: resource.id,
      name: resource.name,
      model: hit.row.model,
      mappings: [target.mapping],
      type: hit.row.effectiveType,
      priority: target.priority,
      weight: target.weight,
      protocol: resource.ai?.protocol || 'anthropic',
      endpointTypes: [
        ...new Set((hit.row.effectiveEndpoints || []).map((endpoint) => endpoint.type)),
      ],
      enabled: Boolean(resource.enabled) && Boolean(hit.row.enabled),
      hasKey: Boolean(resource.ai?.hasKey),
      auth: resource.ai?.auth || 'auto',
    });
  }
  return { mode: resolved.mode, targets };
}

function previewAiConfig(
  value: NormalizedAggregateValue,
  warnings: string[],
  deps: PreviewConfigDeps,
  baseUrl: unknown,
) {
  const preview = previewAiTargets(value, deps);
  const models = preview.targets.flatMap((target) =>
    target.mappings.map((mapping) => ({ ...target, model: mapping })),
  );
  const gateway = `${String(baseUrl || '').replace(/\/+$/, '')}/ai/${value.slug}`;
  return {
    kind: 'ai',
    content: JSON.stringify({ gateway, mode: preview.mode, targets: preview.targets }, null, 2),
    contentType: 'application/json; charset=utf-8',
    stats: {
      targets: preview.targets.length,
      names: new Set(models.map((model) => model.model)).size,
      healthy: preview.targets.filter(
        (target) => target.enabled && (target.hasKey || target.auth === 'none'),
      ).length,
      enabledTargets: preview.targets.filter((target) => target.enabled).length,
      mode: preview.mode,
    },
    warnings,
  };
}

async function previewProfileConfig(
  value: NormalizedAggregateValue,
  warnings: string[],
  deps: PreviewConfigDeps,
  baseUrl: unknown,
) {
  const names = normalizeSubscriptionNames(value.config?.subscriptions);
  const existingSubscriptions =
    typeof deps.resolveExistingSubscriptions === 'function'
      ? await deps.resolveExistingSubscriptions(names)
      : null;
  const generated = deps.buildProfileContent(
    { ...value, id: 0, name: value.name },
    {
      baseUrl,
      maskTokens: true,
      createLinks: false,
      existingSubscriptions,
      allowSoftSkipped: true,
    },
  );
  return {
    kind: 'profile',
    content: generated.content,
    contentType: 'text/yaml; charset=utf-8',
    stats: generated.stats,
    skipped: generated.skipped,
    warnings: [...warnings, ...generated.warnings],
    tokensMasked: true,
  };
}

function previewFileConfig(
  value: NormalizedAggregateValue,
  warnings: string[],
  deps: PreviewConfigDeps,
): Record<string, unknown> {
  try {
    const built = deps.buildFileAggregateContent(value);
    return {
      kind: 'file',
      content: built.content,
      contentType: built.contentType,
      stats: built.stats,
      skipped: built.skipped,
      warnings: built.partial ? [...warnings, '部分成员不可用，生成时会跳过'] : warnings,
    };
  } catch (err) {
    const error = err as { message?: string } | null | undefined;
    return {
      kind: 'file',
      content: '',
      contentType: 'text/plain; charset=utf-8',
      stats: { format: value.config?.format || '', resources: 0, enabledResources: 0 },
      skipped: [],
      warnings: [...warnings, error?.message || '当前没有可用成员'],
    };
  }
}

async function previewSubstoreConfig(
  value: NormalizedAggregateValue,
  warnings: string[],
  baseUrl: unknown,
  deps: PreviewConfigDeps,
) {
  const generated = await deps.buildAggregateConfig(value, deps);
  return {
    kind: 'substore',
    content: deps.renderAggregateContent(generated.content, baseUrl),
    stats: generated.stats,
    warnings,
  };
}

export async function previewConfigFromInput(
  input: unknown,
  baseUrl: unknown,
  deps: PreviewConfigDeps,
): Promise<Record<string, unknown>> {
  const { errors, warnings, fieldErrors, value } = deps.normalizeAggregateInput(input);
  if (errors.length) throw normalizeFailure(deps, errors, fieldErrors, warnings);

  if (value.kind === 'rules') {
    return previewRulesConfig(value, warnings, deps);
  }
  if (value.kind === 'book_source') {
    return previewBookSourceConfig(value, warnings, deps);
  }
  if (value.kind === 'tvbox') {
    // 预览中的聚合 token 一律掩码；正式公开输出才使用完整 token（S-14）。
    const previewAggregate = {
      ...value,
      accessToken: value.accessToken ? '****' : '',
    };
    const preview = deps.previewTvboxAggregate(value.config, baseUrl, previewAggregate);
    return { kind: 'tvbox', ...preview, warnings: [...warnings, ...preview.warnings] };
  }
  if (value.kind === 'ai') {
    return previewAiConfig(value, warnings, deps, baseUrl);
  }
  if (value.kind === 'profile') {
    return await previewProfileConfig(value, warnings, deps, baseUrl);
  }
  if (value.kind === 'file') {
    return previewFileConfig(value, warnings, deps);
  }
  return previewSubstoreConfig(value, warnings, baseUrl, deps);
}
