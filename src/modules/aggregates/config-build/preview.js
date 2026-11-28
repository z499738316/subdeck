/*
 * previewAggregateConfig 实现（S4-10 从 src/aggregates.js 搬移，六类分支拆为
 * ≤60 行的内部 helper，行为与输出逐字节不变）。
 * 公开入口仍是 src/aggregates.js 的 previewAggregateConfig(input, baseUrl)，它把
 * normalizeAggregateInput / DEFAULT_AI_MODEL_WEIGHT / buildBookSourceAggregateContent
 * 等门面与 normalize/ 私有能力以冻结 deps 注入（S4-7 先例）；本目录只允许
 * src/aggregates.js 引用。
 */
import { findResourceById } from '../../../db.js';
import { previewBookSourceHealthAggregate } from '../../../book-source-checks.js';
import { previewTvboxAggregate } from '../../../tvbox-aggregates.js';
import { buildProfileContent } from '../../../profile.js';
import { HttpError } from '../../../errors.js';
import { resolveAggregateTargets, resolveTargetRow } from '../../../shared/ai/aggregate-targets.js';
import { buildFileAggregateContent } from './file-content.js';
import { buildRulesAggregateContent } from './rules-content.js';
import { buildAggregateConfig } from './generate.js';
import { renderAggregateContent } from './yaml.js';

function previewRulesConfig(value, warnings) {
  const result = buildRulesAggregateContent({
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

function previewBookSourceConfig(value, warnings, deps) {
  let result;
  try {
    result = deps.buildBookSourceAggregateContent({
      ...value,
      id: 0,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    result = {
      content: '[]\n',
      contentType: 'application/json; charset=utf-8',
      stats: { resources: 0, bookSources: 0, duplicates: 0, skipped: 0 },
      skipped: [],
      warnings: [err.message || '当前范围没有可用书源'],
    };
  }
  const health = previewBookSourceHealthAggregate({
    mode: value.config.mode,
    resourceIds: value.config.resourceIds,
    healthFilter: value.config.healthFilter,
  });
  return {
    kind: 'book_source',
    content: result.content,
    contentType: result.contentType,
    stats: { ...result.stats, health },
    skipped: result.skipped,
    warnings: [...warnings, ...result.warnings, ...health.warnings],
  };
}

function previewAiTargets(value) {
  const resolved = resolveAggregateTargets(value.config, findResourceById);
  const targets = [];
  for (const target of resolved.targets) {
    const resource = findResourceById(target.resourceId);
    const hit = resolveTargetRow(target, resource);
    if (!hit.ok) continue;
    targets.push({
      id: resource.id,
      name: resource.name,
      // 上游名与对外名分开：编辑/预览面板据此展示目标与可用 model。
      model: hit.row.model,
      mappings: [...hit.row.mappings],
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

function previewAiConfig(value, warnings, deps, baseUrl) {
  void deps;
  const preview = previewAiTargets(value);
  const models = preview.targets.flatMap((target) =>
    target.mappings.map((mapping) => ({ ...target, model: mapping })),
  );
  const gateway = `${String(baseUrl || '').replace(/\/+$/, '')}/cc/${value.slug}`;
  return {
    kind: 'ai',
    content: JSON.stringify(
      {
        gateway,
        mode: preview.mode,
        targets: preview.targets,
      },
      null,
      2,
    ),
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

function previewProfileConfig(value, warnings, baseUrl) {
  const generated = buildProfileContent(
    { ...value, id: 0, name: value.name },
    { baseUrl, maskTokens: true, createLinks: false },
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

function previewFileConfig(value, warnings) {
  try {
    const built = buildFileAggregateContent(value);
    return {
      kind: 'file',
      content: built.content,
      contentType: built.contentType,
      stats: built.stats,
      skipped: built.skipped,
      warnings: built.partial ? [...warnings, '部分成员不可用，生成时会跳过'] : warnings,
    };
  } catch (err) {
    return {
      kind: 'file',
      content: '',
      contentType: 'text/plain; charset=utf-8',
      stats: { format: value.config?.format || '', resources: 0, enabledResources: 0 },
      skipped: [],
      warnings: [...warnings, err?.message || '当前没有可用成员'],
    };
  }
}

async function previewSubstoreConfig(value, warnings, baseUrl, deps) {
  const generated = await buildAggregateConfig(value, deps);
  return {
    kind: 'substore',
    content: renderAggregateContent(generated.content, baseUrl),
    stats: generated.stats,
    warnings,
  };
}

export async function previewConfigFromInput(input, baseUrl, deps) {
  const { errors, warnings, value } = deps.normalizeAggregateInput(input);
  if (errors.length) throw new HttpError(400, errors[0], { errors });

  if (value.kind === 'rules') {
    return previewRulesConfig(value, warnings);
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
    const preview = previewTvboxAggregate(value.config, baseUrl, previewAggregate);
    return { kind: 'tvbox', ...preview, warnings: [...warnings, ...preview.warnings] };
  }
  if (value.kind === 'ai') {
    return previewAiConfig(value, warnings, deps, baseUrl);
  }
  if (value.kind === 'profile') {
    return previewProfileConfig(value, warnings, baseUrl);
  }
  if (value.kind === 'file') {
    return previewFileConfig(value, warnings);
  }
  return previewSubstoreConfig(value, warnings, baseUrl, deps);
}
