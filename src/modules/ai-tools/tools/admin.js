import { HttpError } from '../../../infra/errors.js';
import { RULE_TYPES, isLegadoRuleType, normalizeRuleType } from '../../legado/rules/index.js';
import { allocateSlug, resourceSlugPrefix } from '../../../shared/slug.js';
import { KINDS } from '../../b3b/resources/constants.js';
import { computeStats } from '../../b3b/resources/content.js';
import { isResourceSlugTaken, resolveToolData } from '../data.js';
import { KIND_LABELS, RULE_TYPE_LABELS } from '../labels.js';
import { normalizeResourceInput } from '../resource-normalize.js';
import { resolveTargetResource, sourceSyncWarnings, tvboxStats, yamlSafeName } from './shared.js';

export function resourceTypeLabel(kind, ruleType) {
  if (kind === 'rules') {
    return RULE_TYPE_LABELS[normalizeRuleType(ruleType)] || '规则';
  }
  return KIND_LABELS[kind] || '配置';
}

/**
 * 需要显式保留提交的 slug（合法且可用），否则随机生成。
 * 同一轮对话里尚未写库的创建提案也占用命名空间：exists = 已生成的提案
 * slug，再叠加资源/聚合共享命名空间。
 * 显式冲突抛 HttpError 409、语法非法抛 400，不再自动追加 -2 后缀。
 */
function resolveProposalSlug(args, ctx, data, { kind, ruleType }) {
  const actionSlugs = new Set(
    ctx.actions
      .filter((action) => action.type === 'create' && typeof action.slug === 'string')
      .map((action) => action.slug),
  );
  const actionExists = (candidate) => actionSlugs.has(candidate);
  // 显式 slug：语法/保留字/命名空间冲突沿用旧 slug service 的精确语义。
  const submitted = data.assertSubmittedResourceSlug(args.slug, { exists: actionExists });
  if (submitted) return submitted;
  // 随机分支：纯生成 + 同一轮提案与资源/聚合共享命名空间去重。
  const namespaceExists = (candidate) =>
    actionExists(candidate) || isResourceSlugTaken(data, candidate);
  try {
    return allocateSlug({ prefix: resourceSlugPrefix(kind, ruleType), exists: namespaceExists });
  } catch (err) {
    if (err?.code === 'SLUG_COLLISION_EXHAUSTED') {
      throw new HttpError(409, '公开链接生成冲突过多，请稍后重试', {
        code: 'SLUG_COLLISION_EXHAUSTED',
      });
    }
    throw err;
  }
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

function buildCreateProposal(args, content, { kind, ruleType, slug, name }, data) {
  const typeLabel = resourceTypeLabel(kind, ruleType);
  const normalized = normalizeResourceInput(
    {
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
    },
    null,
    data,
  );
  return { typeLabel, ...normalized };
}

export function toolProposeCreateResource(args, ctx) {
  const data = resolveToolData(ctx);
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
  const slug = resolveProposalSlug(args, ctx, data, { kind, ruleType });
  const { errors, warnings, value } = buildCreateProposal(
    args,
    content,
    {
      kind,
      ruleType,
      slug,
      name,
    },
    data,
  );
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
  const data = resolveToolData(ctx);
  const target = resolveTargetResource(args, ctx, data);
  if (!target) return { ok: false, error: '找不到要修改的资源，请先确认资源 id' };
  if (target.kind === 'ai_model') {
    return { ok: false, error: 'AI 模型资源涉及密钥，AI 助手不能修改' };
  }
  const content = typeof args.content === 'string' ? args.content : '';
  if (!content.trim()) return { ok: false, error: 'content 不能为空' };

  const { errors, warnings, value } = normalizeResourceInput({ content }, target, data);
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
