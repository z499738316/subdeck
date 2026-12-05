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

function normalizeFailure(deps, errors, fieldErrors, warnings) {
  if (typeof deps.normalizeError === 'function') {
    return deps.normalizeError(errors, fieldErrors, warnings);
  }
  return new HttpError(400, errors[0], { errors });
}

function previewRulesConfig(value, warnings, deps) {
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

function previewAiTargets(value, deps) {
  const resolved = resolveAggregateTargets(value.config, deps.findResourceById);
  const targets = [];
  for (const target of resolved.targets) {
    const resource = deps.findResourceById(target.resourceId);
    const hit = resolveTargetRow(target, resource);
    if (!hit.ok) continue;
    targets.push({
      id: resource.id,
      name: resource.name,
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
  const preview = previewAiTargets(value, deps);
  const models = preview.targets.flatMap((target) =>
    target.mappings.map((mapping) => ({ ...target, model: mapping })),
  );
  const gateway = `${String(baseUrl || '').replace(/\/+$/, '')}/cc/${value.slug}`;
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

function previewProfileConfig(value, warnings, deps, baseUrl) {
  const generated = deps.buildProfileContent(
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

function previewFileConfig(value, warnings, deps) {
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
  const generated = await deps.buildAggregateConfig(value, deps);
  return {
    kind: 'substore',
    content: deps.renderAggregateContent(generated.content, baseUrl),
    stats: generated.stats,
    warnings,
  };
}

export async function previewConfigFromInput(input, baseUrl, deps) {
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
    return previewProfileConfig(value, warnings, deps, baseUrl);
  }
  if (value.kind === 'file') {
    return previewFileConfig(value, warnings, deps);
  }
  return previewSubstoreConfig(value, warnings, baseUrl, deps);
}
