/* B3b aggregates 归一化接线：严格 422、slug 分配、按 kind 的 config 键白名单。 */
import { randomBytes } from 'node:crypto';
import { HttpError } from '../../../infra/errors.js';
import {
  allocateSlug,
  aggregateSlugPrefix,
  isValidSlug,
  isReservedSlug,
} from '../../../shared/slug.js';
import { normalizeTvboxSpec } from '../../tvbox/core/index.js';
import { AGGREGATE_KINDS, DEFAULT_AGGREGATE_OPTIONS } from './normalize/constants.js';
import { normalizeAiModelWeights, normalizeAiStrategy } from './normalize/ai-weights.js';
import { normalizeAggregateWithDeps } from './normalize/core.js';
import { normalizeProfileConfigCore } from '../../profile/service.js';

const SLUG_ERROR_MESSAGE = '公开链接只能包含小写字母、数字和短横线，且不超过 56 个字符';
const BEHAVIORS = ['classical', 'domain', 'ipcidr'];
const FORMATS = ['text', 'yaml'];
const CONFIG_KEYS = Object.freeze({
  substore: ['subscriptions', 'nodeDrop'],
  rules: ['ruleType', 'behavior', 'format'],
  ai: ['mode', 'targets', 'budget', 'modelIds', 'strategy', 'failover', 'modelWeights'],
  book_source: ['mode', 'resourceIds', 'healthFilter'],
  file: ['format', 'resourceIds'],
  profile: ['subscriptions', 'rules', 'groups', 'settings', 'final'],
});

export function generateAccessToken() {
  return `sk-${randomBytes(24).toString('base64url')}`;
}

function submittedSlug(input, errors) {
  if (input.slug === undefined || input.slug === null) return '';
  const submitted = String(input.slug).trim();
  if (submitted && (!isValidSlug(submitted) || isReservedSlug(submitted))) {
    errors.push(SLUG_ERROR_MESSAGE);
  }
  return submitted;
}

function allocateOrConflict(options) {
  try {
    return allocateSlug(options);
  } catch (err) {
    if (err?.code === 'SLUG_COLLISION_EXHAUSTED') {
      throw new HttpError(409, '公开链接生成冲突过多，请稍后重试', {
        code: 'slug_collision_exhausted',
      });
    }
    throw err;
  }
}

export function buildAggregateNormalizeDeps({ repository, views }) {
  function resolveAggregateSlugInput(input, existing, kind, errors, knownKinds) {
    const submitted = submittedSlug(input, errors);
    if (submitted) return submitted;
    let slug = existing?.slug ?? '';
    if (!existing && knownKinds.includes(kind)) {
      const ruleType = kind === 'rules' ? String(input.config?.ruleType || 'proxy') : '';
      slug = allocateOrConflict({
        prefix: aggregateSlugPrefix(kind, ruleType),
        exists: (candidate) => repository.slugTaken(candidate),
      });
    }
    if (!slug) errors.push(SLUG_ERROR_MESSAGE);
    return slug;
  }

  function readAggregateRow(id) {
    const aggregate = views.findAggregateById(id);
    if (!aggregate) return null;
    return {
      id: aggregate.id,
      slug: aggregate.slug,
      name: aggregate.name,
      kind: aggregate.kind,
      config: aggregate.config,
      enabled: aggregate.enabled,
      accessToken: aggregate.accessToken,
    };
  }

  const profileDeps = Object.freeze({
    findResourceById: views.findResourceById,
    isSubscriptionEnabled: repository.isSubscriptionEnabled,
    readAggregateRow,
  });

  function normalizeProfileConfig(raw, options) {
    return normalizeProfileConfigCore(raw, options, profileDeps);
  }

  return Object.freeze({
    resolveAggregateSlugInput,
    findResourceById: views.findResourceById,
    listResourcesByKind: (kind) =>
      repository.listResourceRowsByKind(kind).map((row) => views.rowToResource(row)),
    generateAccessToken,
    normalizeProfileConfig,
    normalizeTvboxSpec,
    BEHAVIORS,
    FORMATS,
  });
}

function fieldErrorsOf(result) {
  if (Array.isArray(result.fieldErrors) && result.fieldErrors.length) {
    return result.fieldErrors.map((item) => ({
      path: String(item.field || 'body').startsWith('body.')
        ? String(item.field)
        : `body.${item.field || ''}`.replace(/\.$/, ''),
      message: String(item.message || '字段校验未通过').slice(0, 200),
    }));
  }
  return (result.errors || []).slice(0, 20).map((message) => ({
    path: 'body',
    message: String(message).slice(0, 200),
  }));
}

export function validationError(result) {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: fieldErrorsOf(result),
  });
}

export function assertConfigKeys(kind, input) {
  const config = input?.config;
  if (!config || typeof config !== 'object' || Array.isArray(config)) return;
  const allowed = CONFIG_KEYS[kind];
  if (!allowed) return;
  for (const key of Object.keys(config)) {
    if (!allowed.includes(key)) {
      throw new HttpError(422, '请求参数校验未通过', {
        code: 'validation_failed',
        fieldErrors: [{ path: `body.config.${key}`, message: '不支持的配置字段' }],
      });
    }
  }
}

function liftSubscriptions(input) {
  if (!input || typeof input !== 'object') return input;
  if (input.subscriptions !== undefined) return input;
  const config = input.config;
  if (!config || typeof config !== 'object' || Array.isArray(config)) return input;
  if (config.subscriptions === undefined) return input;
  return { ...input, subscriptions: config.subscriptions };
}

export function normalizeAggregateInputV3(input, existing, deps) {
  const lifted = liftSubscriptions(input);
  const kind = String(existing ? existing.kind : (lifted?.kind ?? 'substore'));
  assertConfigKeys(kind, lifted);
  return normalizeAggregateWithDeps(lifted, existing, deps);
}

export { AGGREGATE_KINDS, DEFAULT_AGGREGATE_OPTIONS, normalizeAiModelWeights, normalizeAiStrategy };
