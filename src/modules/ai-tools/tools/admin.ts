import { HttpError } from '../../../infra/errors.js';
import { RULE_TYPES, isLegadoRuleType, normalizeRuleType } from '../../legado/rules/index.js';
import { allocateSlug, resourceSlugPrefix } from '../../../shared/slug.js';
import { KINDS } from '../../b3b/resources/constants.js';
import { computeStats } from '../../b3b/resources/content.js';
import { isResourceSlugTaken, resolveToolData } from '../data.js';
import { KIND_LABELS, RULE_TYPE_LABELS } from '../labels.js';
import { normalizeResourceInput } from '../resource-normalize.js';
import { resolveTargetResource, sourceSyncWarnings, tvboxStats, yamlSafeName } from './shared.js';
import type { ToolContextView } from './shared.js';

/** 提案入参视图：模型参数按既有字段读取（同 base）。 */
type ProposalArgsView = {
  kind?: string;
  rule_type?: unknown;
  ruleType?: unknown;
  content?: unknown;
  name?: unknown;
  slug?: unknown;
  summary?: unknown;
  behavior?: unknown;
  format?: unknown;
  description?: unknown;
  resource_id?: unknown;
  resourceId?: unknown;
};

/** 提案数据 seam 视图：保留两参 assertSubmittedResourceSlug（同轮未落库提案占用 slug）。 */
type AdminDataView = {
  resourceSlugTaken?: (slug: string) => unknown;
  assertSubmittedResourceSlug: (
    slug: unknown,
    options?: { exists?: (candidate: string) => boolean },
  ) => string;
};

/** 归一后的资源值（与 b3b 归一结果同形）。 */
type NormalizedValue = ReturnType<typeof normalizeResourceInput>['value'];

/** 标签表按字符串索引读取（表本身只有具名键，值来自 2.x 常量）。 */
const RULE_TYPE_LABEL_INDEX: Record<string, string> = RULE_TYPE_LABELS;
const KIND_LABEL_INDEX: Record<string, string> = KIND_LABELS;
const KIND_INDEX: readonly string[] = KINDS;

export function resourceTypeLabel(kind: string, ruleType: unknown): string {
  if (kind === 'rules') {
    return RULE_TYPE_LABEL_INDEX[normalizeRuleType(ruleType)] || '规则';
  }
  return KIND_LABEL_INDEX[kind] || '配置';
}

/**
 * 需要显式保留提交的 slug（合法且可用），否则随机生成。
 * 同一轮对话里尚未写库的创建提案也占用命名空间：exists = 已生成的提案
 * slug，再叠加资源/聚合共享命名空间。
 * 显式冲突抛 HttpError 409、语法非法抛 400，不再自动追加 -2 后缀。
 */
function resolveProposalSlug(
  args: ProposalArgsView,
  ctx: ToolContextView,
  data: AdminDataView,
  { kind, ruleType }: { kind: string; ruleType: string },
): string {
  const actionSlugs = new Set(
    ctx.actions
      .filter((action) => action.type === 'create' && typeof action.slug === 'string')
      .map((action) => action.slug),
  );
  const actionExists = (candidate: string) => actionSlugs.has(candidate);
  // 显式 slug：语法/保留字/命名空间冲突沿用旧 slug service 的精确语义。
  const submitted = data.assertSubmittedResourceSlug(args.slug, { exists: actionExists });
  if (submitted) return submitted;
  // 随机分支：纯生成 + 同一轮提案与资源/聚合共享命名空间去重。
  const namespaceExists = (candidate: string) =>
    actionExists(candidate) || isResourceSlugTaken(data, candidate);
  try {
    return allocateSlug({ prefix: resourceSlugPrefix(kind, ruleType), exists: namespaceExists });
  } catch (err) {
    // 异常对象边界：只读取既有错误码判定字段（同 base）。
    if ((err as { code?: unknown } | null | undefined)?.code === 'SLUG_COLLISION_EXHAUSTED') {
      throw new HttpError(409, '公开链接生成冲突过多，请稍后重试', {
        code: 'SLUG_COLLISION_EXHAUSTED',
      });
    }
    throw err;
  }
}

function createActionStats(kind: string, ruleType: string, value: NormalizedValue) {
  if (kind === 'tvbox_json') return tvboxStats(value.content);
  if (kind === 'legado_book_source' || (kind === 'rules' && isLegadoRuleType(ruleType))) {
    // 内容统计在 legado/rules 分支只读取 kind/ruleType/content（与 base 直接传 value 等价）。
    return computeStats({ kind: value.kind, ruleType: value.ruleType, content: value.content });
  }
  return null;
}

function buildCreateAction(
  args: ProposalArgsView,
  ctx: ToolContextView,
  {
    kind,
    ruleType,
    typeLabel,
    value,
    warnings,
  }: {
    kind: string;
    ruleType: string;
    typeLabel: string;
    value: NormalizedValue;
    warnings: string[];
  },
) {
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

function buildCreateProposal(
  args: ProposalArgsView,
  content: string,
  { kind, ruleType, slug, name }: { kind: string; ruleType: string; slug: string; name: string },
  data: unknown,
) {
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

export function toolProposeCreateResource(args: unknown, ctx: unknown) {
  const view = args as ProposalArgsView;
  const context = ctx as ToolContextView;
  const data = resolveToolData(context) as AdminDataView;
  const kind = KIND_INDEX.includes(view.kind ?? '') ? (view.kind ?? '') : '';
  if (!kind) {
    return { ok: false, error: 'kind 必须是 rules、tvbox_json、legado_book_source 或 raw' };
  }
  if (kind === 'ai_model') return { ok: false, error: 'AI 助手不能创建 AI 模型资源' };
  const rawRuleType = view.rule_type ?? view.ruleType;
  const badRuleType =
    kind === 'rules' &&
    rawRuleType !== undefined &&
    rawRuleType !== null &&
    !RULE_TYPES.includes(String(rawRuleType));
  if (badRuleType) return { ok: false, error: `rule_type 必须是 ${RULE_TYPES.join('、')}` };
  const ruleType = kind === 'rules' ? normalizeRuleType(String(rawRuleType ?? '')) : '';
  const content = typeof view.content === 'string' ? view.content : '';
  if (!content.trim()) return { ok: false, error: 'content 不能为空' };

  const typeLabel = resourceTypeLabel(kind, ruleType);
  const name = yamlSafeName(view.name) || `AI 生成的${typeLabel}`;
  const slug = resolveProposalSlug(view, context, data, { kind, ruleType });
  const { errors, warnings, value } = buildCreateProposal(
    view,
    content,
    { kind, ruleType, slug, name },
    data,
  );
  if (errors.length) {
    return { ok: false, errors, warnings, error: errors[0] };
  }

  const action = buildCreateAction(view, context, {
    kind,
    ruleType,
    typeLabel,
    value,
    warnings,
  });
  context.actions.push(action);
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

export function toolProposeUpdateResource(args: unknown, ctx: unknown) {
  const view = args as ProposalArgsView;
  const context = ctx as ToolContextView;
  const data = resolveToolData(context) as AdminDataView;
  const target = resolveTargetResource(view, context, data);
  if (!target) return { ok: false, error: '找不到要修改的资源，请先确认资源 id' };
  if (target.kind === 'ai_model') {
    return { ok: false, error: 'AI 模型资源涉及密钥，AI 助手不能修改' };
  }
  const content = typeof view.content === 'string' ? view.content : '';
  if (!content.trim()) return { ok: false, error: 'content 不能为空' };

  const { errors, warnings, value } = normalizeResourceInput({ content }, target, data);
  if (errors.length) {
    return { ok: false, errors, warnings, error: errors[0] };
  }
  warnings.push(...sourceSyncWarnings(target));

  const action = {
    id: `action-${context.actions.length + 1}`,
    type: 'update',
    summary: String(view.summary ?? `修改资源「${target.name}」`).slice(0, 300),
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
          ? computeStats({
              kind: target.kind,
              ruleType: target.ruleType,
              content: value.content,
            })
          : null,
    warnings: warnings.slice(0, 30),
  };
  context.actions.push(action);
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
