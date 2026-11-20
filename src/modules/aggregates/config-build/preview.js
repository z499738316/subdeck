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

function previewAiModels(value, deps) {
  const models = [];
  const modelWeights = value.config.modelWeights || {};
  for (const id of value.config.modelIds) {
    const resource = findResourceById(id);
    if (!resource || resource.kind !== 'ai_model') continue;
    models.push({
      id: resource.id,
      name: resource.name,
      model: resource.ai?.model || '',
      protocol: resource.ai?.protocol || 'anthropic',
      endpointTypes: (resource.ai?.endpoints || []).map((item) => item.type),
      enabled: Boolean(resource.enabled),
      hasKey: Boolean(resource.ai?.hasKey),
      auth: resource.ai?.auth || 'auto',
      // 权重不是密钥，可明文展示；缺省按 10，与读接口口径一致。
      weight: modelWeights[String(resource.id)] ?? deps.DEFAULT_AI_MODEL_WEIGHT,
    });
  }
  return models;
}

function previewAiConfig(value, warnings, deps, baseUrl) {
  const models = previewAiModels(value, deps);
  const gateway = `${String(baseUrl || '').replace(/\/+$/, '')}/cc/${value.slug}`;
  return {
    kind: 'ai',
    content: JSON.stringify(
      {
        gateway,
        strategy: value.config.strategy,
        failover: value.config.failover,
        models,
      },
      null,
      2,
    ),
    contentType: 'application/json; charset=utf-8',
    stats: {
      models: models.length,
      enabledModels: models.filter((model) => model.enabled).length,
      readyModels: models.filter(
        (model) => model.enabled && (model.hasKey || model.auth === 'none'),
      ).length,
      strategy: value.config.strategy,
      failover: value.config.failover,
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
    const preview = previewTvboxAggregate(value.config, baseUrl);
    return { kind: 'tvbox', ...preview, warnings: [...warnings, ...preview.warnings] };
  }
  if (value.kind === 'ai') {
    return previewAiConfig(value, warnings, deps, baseUrl);
  }
  if (value.kind === 'profile') {
    return previewProfileConfig(value, warnings, baseUrl);
  }
  return previewSubstoreConfig(value, warnings, baseUrl, deps);
}
