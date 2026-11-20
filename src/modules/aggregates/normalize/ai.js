/*
 * AI 聚合归一化分支（S4-3 从 src/aggregates.js 搬移）。
 * 顺序：config 格式 → 模型过滤与警告 → 场景校验 → 场景/模型类型 → 策略 → 权重 → 预算 →
 * 访问密钥自动生成。资源对象只在局部读取 name / kind / enabled / ai.auth / ai.hasKey /
 * ai.modelType，不进入返回值。
 */
import { randomToken } from '../../../infra/crypto.js';
import { findResourceById } from '../../../db.js';
import { normalizeAiBudget } from '../../../shared/ai/budget-config.js';
import {
  AI_AGGREGATE_SCENES,
  aiModelTypeInfo,
  aiSceneAcceptsModelType,
  aiSceneInfo,
  normalizeAiScene,
} from '../../../shared/ai/protocol/index.js';
import { isLegacyAiStrategy, normalizeAiModelWeights } from './ai-weights.js';
import { AI_STRATEGIES, LEGACY_AI_STRATEGY_LABELS } from './constants.js';

function readAiSourceConfig(input, existing, errors) {
  const rawConfig = input.config ?? (existing?.kind === 'ai' ? existing.config : {});
  if (rawConfig && (typeof rawConfig !== 'object' || Array.isArray(rawConfig))) {
    errors.push('AI 聚合配置格式不正确');
  }
  return rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig) ? rawConfig : {};
}

function collectAiModels(input, existing, sourceConfig, ctx) {
  const { errors, warnings } = ctx;
  const rawModelIds =
    input.modelIds ??
    sourceConfig.modelIds ??
    (existing?.kind === 'ai' ? existing.config?.modelIds : []);
  if (!Array.isArray(rawModelIds)) errors.push('AI 模型列表格式不正确');
  const seenModels = new Set();
  const modelIds = [];
  const modelNames = new Map();
  for (const raw of Array.isArray(rawModelIds) ? rawModelIds : []) {
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0 || seenModels.has(id)) continue;
    seenModels.add(id);
    const resource = findResourceById(id);
    if (!resource) {
      warnings.push(`AI 模型 #${id} 不存在，已忽略`);
      continue;
    }
    if (resource.kind !== 'ai_model') {
      warnings.push(`「${resource.name}」不是 AI 模型资源，已忽略`);
      continue;
    }
    if (!resource.enabled) {
      warnings.push(`「${resource.name}」已停用，暂不参与网关`);
    } else if (resource.ai?.auth !== 'none' && !resource.ai?.hasKey) {
      warnings.push(`「${resource.name}」还没有配置 API Key，请求时会跳过`);
    }
    modelNames.set(id, resource.name);
    modelIds.push(id);
  }
  if (!modelIds.length) errors.push('请至少选择一个 AI 模型');
  return { modelIds, modelNames };
}

/*
 * 网关场景（1.33.0）：新建默认 chat，旧聚合缺失按 chat。服务端强校验，
 * 不依赖前端过滤；语音场景同时接受 TTS 与 ASR，其余场景只接受对应类型。
 */
function resolveAiScene(input, existing, sourceConfig, errors) {
  const rawScene =
    input.scene ??
    sourceConfig.scene ??
    (existing?.kind === 'ai' ? existing.config?.scene : undefined);
  let scene = normalizeAiScene(rawScene);
  if (rawScene !== undefined && rawScene !== null && rawScene !== '') {
    const candidate = String(rawScene).trim().toLowerCase();
    if (!AI_AGGREGATE_SCENES.includes(candidate)) {
      errors.push(`网关场景必须是 ${AI_AGGREGATE_SCENES.join(' / ')} 之一`);
    } else {
      scene = candidate;
    }
  }
  return scene;
}

function checkAiSceneModels(scene, modelIds, modelNames, errors) {
  for (const id of modelIds) {
    const resource = findResourceById(id);
    const modelType = resource?.ai?.modelType || 'chat';
    if (aiSceneAcceptsModelType(scene, modelType)) continue;
    const typeLabel = aiModelTypeInfo(modelType)?.label || modelType;
    const sceneLabel = aiSceneInfo(scene)?.label || scene;
    errors.push(
      `模型「${modelNames.get(id) || resource?.name || `#${id}`}」是「${typeLabel}」，不能加入${sceneLabel}`,
    );
  }
}

// 新写入产生 first / weighted / normal；旧 random / round_robin 升级为 weighted 并提示，
// 未知值同样回退 weighted，但不让已有脚本直接 400。
function resolveAiStrategy(sourceConfig, warnings) {
  const rawStrategy = sourceConfig.strategy;
  let strategy = 'weighted';
  if (AI_STRATEGIES.has(rawStrategy)) {
    strategy = rawStrategy;
  } else if (isLegacyAiStrategy(rawStrategy)) {
    warnings.push(`切换策略「${LEGACY_AI_STRATEGY_LABELS[rawStrategy]}」已升级为「权重」`);
  } else if (rawStrategy !== undefined && rawStrategy !== null) {
    warnings.push('切换策略不合法，已使用权重');
  }
  return strategy;
}

// D8：预算未提交时保留已有配置；提交空对象视为清空。
function resolveAiBudget(existing, sourceConfig, errors) {
  let budget = existing?.kind === 'ai' ? existing.config?.budget || null : null;
  if (sourceConfig.budget !== undefined) {
    if (
      sourceConfig.budget === null ||
      sourceConfig.budget === '' ||
      (typeof sourceConfig.budget === 'object' &&
        !Array.isArray(sourceConfig.budget) &&
        Object.keys(sourceConfig.budget).length === 0)
    ) {
      budget = null;
    } else if (typeof sourceConfig.budget !== 'object' || Array.isArray(sourceConfig.budget)) {
      errors.push('预算配置格式不正确');
    } else {
      const budgetResult = normalizeAiBudget(sourceConfig.budget);
      errors.push(...budgetResult.errors);
      budget = budgetResult.value;
    }
  }
  return budget;
}

export function normalizeAi(input, existing, ctx) {
  const { errors, warnings } = ctx;
  const sourceConfig = readAiSourceConfig(input, existing, errors);
  const { modelIds, modelNames } = collectAiModels(input, existing, sourceConfig, ctx);
  const scene = resolveAiScene(input, existing, sourceConfig, errors);
  checkAiSceneModels(scene, modelIds, modelNames, errors);
  const strategy = resolveAiStrategy(sourceConfig, warnings);
  // 「首个生效」也可以开启故障转移：正常从第 1 个开始，失败后按顺序尝试下一个。
  const failover = sourceConfig.failover === undefined ? true : Boolean(sourceConfig.failover);
  const modelWeights = normalizeAiModelWeights(modelIds, sourceConfig.modelWeights, {
    modelNames,
    // 常规策略不使用权重：权重错误既不阻塞保存也不提示；值仍按 modelIds
    // 归一化后原样保存，切回「权重」后继续使用。
    warn: strategy === 'normal' ? null : (message) => warnings.push(message),
  });
  const budget = resolveAiBudget(existing, sourceConfig, errors);

  ctx.collection = '';
  ctx.ruleIds = [];
  ctx.rulePolicies = {};
  ctx.options = {};
  ctx.config = {
    scene,
    modelIds,
    strategy,
    failover,
    modelWeights,
    ...(budget ? { budget } : {}),
  };
  // 网关 token 与上游 API Key 分开；AI 聚合必须鉴权，未填写时自动生成。
  if (!ctx.accessToken) {
    ctx.accessToken = randomToken(24);
    warnings.push('AI 网关必须启用访问密钥，已自动生成');
  }
}
