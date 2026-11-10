import { isLegadoRuleType, normalizeRuleType } from '../../../legado-rules.js';
import {
  KIND_INFO,
  KINDS,
  RULE_TYPES,
  RULE_TYPE_INFO,
  allocateResourceSlug,
  computeStats,
  normalizeResourceInput,
  resourceSlugTaken,
} from '../../../resources.js';
import { ensureUnique, isReservedSlug, isValidSlug } from '../../../shared/slug.js';
import { resolveTargetResource, sourceSyncWarnings, tvboxStats, yamlSafeName } from './shared.js';

export function resourceTypeLabel(kind, ruleType) {
  if (kind === 'rules') {
    return RULE_TYPE_INFO[normalizeRuleType(ruleType)]?.label || '规则';
  }
  return KIND_INFO[kind]?.label || '配置';
}

/**
 * 同一轮对话里可能生成多个创建提案，尚未写库的 slug 也要避免互相冲突：
 * exists = 已生成的提案 slug ∪ 资源/聚合共享命名空间。
 */
function resolveProposalSlug(args, ctx, { name, kind, ruleType }) {
  const actionSlugs = new Set(
    ctx.actions
      .filter((action) => action.type === 'create' && typeof action.slug === 'string')
      .map((action) => action.slug),
  );
  const exists = (candidate) => actionSlugs.has(candidate);
  const submitted = String(args.slug ?? '').trim();
  if (!isValidSlug(submitted) || isReservedSlug(submitted)) {
    return allocateResourceSlug({ name, kind, ruleType, exists });
  }
  return ensureUnique(submitted, (candidate) => exists(candidate) || resourceSlugTaken(candidate), {
    maxLength: 56,
  });
}

function createActionStats(kind, ruleType, value) {
  if (kind === 'tvbox_json') return tvboxStats(value.content);
  if (kind === 'legado_book_source' || (kind === 'rules' && isLegadoRuleType(ruleType))) {
    return computeStats(value);
  }
  return null;
}

function buildCreateAction(args, ctx, { kind, ruleType, typeLabel, value, warnings }) {
  return {
    id: `action-${ctx.actions.length + 1}`,
    type: 'create',
    summary: String(args.summary ?? `创建${typeLabel}「${value.name}」`).slice(0, 300),
    name: value.name,
    slug: value.slug,
    kind: value.kind,
    ruleType: value.ruleType,
    behavior: value.behavior,
    format: value.format,
    interval: value.interval,
    description: value.description,
    content: value.content,
    stats: createActionStats(kind, ruleType, value),
    warnings: warnings.slice(0, 30),
  };
}

function buildCreateProposal(args, content, { kind, ruleType, slug, name }) {
  const typeLabel = resourceTypeLabel(kind, ruleType);
  const normalized = normalizeResourceInput({
    name,
    slug,
    kind,
    ruleType,
    behavior: args.behavior,
    format: args.format,
    description: String(args.description ?? '由 AI 助手生成').slice(0, 500),
    content,
    interval: 86400,
    accessToken: '',
    sourceUrl: '',
    sourceAutoUpdate: false,
    enabled: true,
  });
  return { typeLabel, ...normalized };
}

export function toolProposeCreateResource(args, ctx) {
  const kind = KINDS.includes(args.kind) ? args.kind : '';
  if (!kind) {
    return { ok: false, error: 'kind 必须是 rules、tvbox_json、legado_book_source 或 raw' };
  }
  if (kind === 'ai_model') return { ok: false, error: 'AI 助手不能创建 AI 模型资源' };
  const rawRuleType = args.rule_type ?? args.ruleType;
  if (
    kind === 'rules' &&
    rawRuleType !== undefined &&
    rawRuleType !== null &&
    !RULE_TYPES.includes(String(rawRuleType))
  ) {
    return { ok: false, error: `rule_type 必须是 ${RULE_TYPES.join('、')}` };
  }
  const ruleType = kind === 'rules' ? normalizeRuleType(String(rawRuleType ?? '')) : '';
  const content = typeof args.content === 'string' ? args.content : '';
  if (!content.trim()) return { ok: false, error: 'content 不能为空' };

  const typeLabel = resourceTypeLabel(kind, ruleType);
  const name = yamlSafeName(args.name) || `AI 生成的${typeLabel}`;
  const slug = resolveProposalSlug(args, ctx, { name, kind, ruleType });
  const { errors, warnings, value } = buildCreateProposal(args, content, {
    kind,
    ruleType,
    slug,
    name,
  });
  if (errors.length) {
    return { ok: false, errors, warnings, error: errors[0] };
  }

  const action = buildCreateAction(args, ctx, { kind, ruleType, typeLabel, value, warnings });
  ctx.actions.push(action);
  return {
    ok: true,
    actionId: action.id,
    message: '已生成创建提案，等待用户确认；不要声称已经创建。',
    resource: {
      name: value.name,
      slug: value.slug,
      kind: value.kind,
      ruleType: value.ruleType,
      behavior: value.behavior,
      format: value.format,
      bytes: Buffer.byteLength(value.content, 'utf8'),
      stats: action.stats,
    },
    warnings: action.warnings,
  };
}

export function toolProposeUpdateResource(args, ctx) {
  const target = resolveTargetResource(args, ctx);
  if (!target) return { ok: false, error: '找不到要修改的资源，请先确认资源 id' };
  if (target.kind === 'ai_model') {
    return { ok: false, error: 'AI 模型资源涉及密钥，AI 助手不能修改' };
  }
  const content = typeof args.content === 'string' ? args.content : '';
  if (!content.trim()) return { ok: false, error: 'content 不能为空' };

  const { errors, warnings, value } = normalizeResourceInput({ content }, target);
  if (errors.length) {
    return { ok: false, errors, warnings, error: errors[0] };
  }
  warnings.push(...sourceSyncWarnings(target));

  const action = {
    id: `action-${ctx.actions.length + 1}`,
    type: 'update',
    summary: String(args.summary ?? `修改资源「${target.name}」`).slice(0, 300),
    resourceId: target.id,
    name: value.name,
    slug: value.slug,
    kind: target.kind,
    ruleType: target.ruleType,
    revision: target.revision,
    content: value.content,
    stats:
      target.kind === 'tvbox_json'
        ? tvboxStats(value.content)
        : target.kind === 'legado_book_source' ||
            (target.kind === 'rules' && isLegadoRuleType(target.ruleType))
          ? computeStats({ ...target, content: value.content })
          : null,
    warnings: warnings.slice(0, 30),
  };
  ctx.actions.push(action);
  return {
    ok: true,
    actionId: action.id,
    message: '已生成修改提案，等待用户确认；不要声称已经保存。',
    resource: {
      id: target.id,
      name: target.name,
      slug: target.slug,
      kind: target.kind,
      revision: target.revision,
      stats: action.stats,
    },
    warnings: action.warnings,
  };
}
