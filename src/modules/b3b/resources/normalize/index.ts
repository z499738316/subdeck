/*
 * normalizeResourceInput 实现（S4-5 从 src/resources.js 搬移）：
 * 公共字段 → slug → 各类型分支（ai → 访问密钥 → 来源链接 → tvbox → 书源 → 订阅清单
 * → Legado 规则 → 代理规则）→ 4 MB 上限 → 按原键序组装返回值。
 * 分支共享同一个 state（content/behavior/format/interval 等按顺序传递）与同一组
 * errors / errorDetails / warnings；kind/ruleType 只在 resolveKindAndRuleType 里计算一次。
 * deps 由 src/resources.js 注入（KINDS / BEHAVIORS / FORMATS / normalizeInterval /
 * normalizeSourceInterval / SOURCE_SYNC_DEFAULT_INTERVAL / normalizeAiModelConfig），
 * 本目录不反向引用 resources.js，也不直接引用 ai-config/。
 */
import { LEGADO_BOOK_SOURCE_KIND } from '../../../legado/core/index.js';
import { RULE_TYPE_PROXY, isLegadoRuleType } from '../../../legado/rules/index.js';
import { OPML_KIND } from '../../../../shared/opml.js';
import { applyAiModel } from './ai-model.js';
import { checkSourceUrl } from './checks.js';
import { applyBookSource, applyLegadoRules, applyOpml, applyProxyRules } from './documents.js';
import { resolveBehaviorFormat, resolveCommonFields, resolveKindAndRuleType } from './fields.js';
import { applyTvbox } from './tvbox.js';
import type { ResourceWriteAi } from '../write.js';
import type { NormalizeDeps } from '../normalize.js';
import type {
  NormalizeContext,
  NormalizeErrorDetail,
  NormalizeExistingLike,
  NormalizeInputLike,
  NormalizeState,
} from './fields.js';

/** 归一化后的资源写入值（按原键序组装）。 */
export type NormalizeValue = {
  slug: string;
  name: string;
  kind: string;
  ruleType: string;
  behavior: string;
  format: string;
  interval: number;
  description: string;
  content: string;
  sourceUrl: string;
  sourceAutoUpdate: boolean;
  sourceInterval: number;
  accessToken: string;
  enabled: boolean | undefined;
  ai?: ResourceWriteAi | null;
};

/** 归一化并校验的返回形状（错误定位 + 可写入值）。 */
export type NormalizeResult = {
  errors: string[];
  errorDetails: NormalizeErrorDetail[];
  warnings: string[];
  value: NormalizeValue;
};

function applyKindBranches(
  state: NormalizeState,
  input: NormalizeInputLike,
  existing: NormalizeExistingLike | null | undefined,
  ctx: NormalizeContext,
  deps: NormalizeDeps,
) {
  const { kind, ruleType } = state;
  if (kind === 'ai_model') applyAiModel(state, input, existing, ctx, deps);
  if (kind !== 'ai_model' && state.sourceUrl) checkSourceUrl(state.sourceUrl, ctx.errors);
  if (kind === 'tvbox_json' && state.content.trim()) applyTvbox(state, ctx);
  if (kind === LEGADO_BOOK_SOURCE_KIND) applyBookSource(state, ctx);
  if (kind === OPML_KIND) applyOpml(state, existing, ctx);
  if (kind === 'rules' && isLegadoRuleType(ruleType)) applyLegadoRules(state, ctx);
  if (kind === 'rules' && ruleType === RULE_TYPE_PROXY) applyProxyRules(state, ctx);
  // 限制的是最终保存 / 发布的内容：YAML 规则集在归一化后可能明显变小，
  // 因此不能按原始输入长度提前拒绝。
  if (kind !== 'ai_model' && Buffer.byteLength(state.content, 'utf8') > 4 * 1024 * 1024) {
    ctx.errors.push('内容不能超过 4 MB');
  }
}

function buildValue(slug: string, state: NormalizeState) {
  return {
    slug,
    name: state.name,
    kind: state.kind,
    ruleType: state.ruleType,
    behavior: state.behavior,
    format: state.format,
    interval: state.interval,
    description: state.description,
    content: state.content,
    sourceUrl: state.sourceUrl,
    sourceAutoUpdate: state.sourceAutoUpdate,
    sourceInterval: state.sourceInterval,
    accessToken: state.accessToken,
    enabled: state.enabled,
    ai: state.ai,
  };
}

/** 归一化并校验用户提交的资源字段；返回 { errors, errorDetails, warnings, value }。 */
export function normalizeResourceFields(
  input: NormalizeInputLike,
  existing: NormalizeExistingLike | null | undefined,
  deps: NormalizeDeps,
): NormalizeResult {
  const errors: string[] = [];
  const errorDetails: NormalizeErrorDetail[] = [];
  const warnings: string[] = [];
  const ctx = { errors, errorDetails, warnings };

  const name = String(input.name ?? existing?.name ?? '').trim();
  const { kind, ruleType } = resolveKindAndRuleType(input, existing, warnings);

  if (!name) errors.push('名称不能为空');
  if (name.length > 80) errors.push('名称不能超过 80 个字符');

  /*
   * 显式提交的 slug 必须符合统一规则（小写/数字/连字符，1-56）且非保留字；
   * 未提交（undefined/null/空串）时：更新沿用 existing.slug，新建随机生成 `<prefix>-<8 位 base36>`。
   */
  const submittedSlug =
    input?.slug === undefined || input?.slug === null ? '' : String(input.slug).trim();
  const slugChanged = Boolean(existing && submittedSlug && submittedSlug !== existing.slug);
  let slug: string;
  const slugErrors: string[] = [];
  if (slugChanged) {
    slug = String(existing?.slug || '');
  } else {
    slug = deps.resolveResourceSlugInput(input, existing, kind, ruleType, slugErrors, deps.KINDS);
  }
  if (slugChanged) {
    errors.push('公开链接创建后不可修改');
    errorDetails.push({ field: 'slug', message: '公开链接创建后不可修改' });
  }
  for (const message of slugErrors) {
    errors.push(message);
    errorDetails.push({ field: 'slug', message });
  }
  if (!deps.KINDS.includes(kind)) errors.push('未知的资源类型');

  const state: NormalizeState = {
    name,
    kind,
    ruleType,
    contentSubmitted: input?.content !== undefined,
    ...resolveBehaviorFormat(input, existing, { kind, ruleType }, warnings, deps),
    ...resolveCommonFields(input, existing, deps),
    ai: null,
  };
  applyKindBranches(state, input, existing, ctx, deps);
  return { errors, errorDetails, warnings, value: buildValue(slug, state) };
}
