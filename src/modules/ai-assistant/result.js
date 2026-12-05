import { BEHAVIORS, FORMATS, KINDS } from '../b3b/resources/constants.js';
import { normalizeRuleType } from '../legado/rules/index.js';
import {
  allocateSlug,
  isReservedSlug,
  isValidSlug,
  resourceSlugPrefix,
} from '../../shared/slug.js';
import { composeBudgetNotice } from './budgets.js';

const SLUG_ERROR_MESSAGE = '公开链接只能包含小写字母、数字和短横线，且不超过 56 个字符';
const RESULT_DATA_REQUIRED = 'AI 结果数据未注入：3.0 组合根必须提供 slug seam';

/** 3.0 组合根必须注入 slug seam；缺失即 fail-closed，不再懒加载旧 slug service。 */
function requireSlugSeam(data) {
  if (
    typeof data?.resourceSlugTaken === 'function' ||
    typeof data?.assertSubmittedResourceSlug === 'function'
  ) {
    return data;
  }
  throw new Error(RESULT_DATA_REQUIRED);
}

function slugTaken(data, candidate) {
  const seam = requireSlugSeam(data);
  if (typeof seam.resourceSlugTaken === 'function')
    return Boolean(seam.resourceSlugTaken(candidate));
  try {
    seam.assertSubmittedResourceSlug(candidate);
    return false;
  } catch (err) {
    if (err?.status === 409) return true;
    throw err;
  }
}

function resolveSubmittedSlug(value, data) {
  const submitted = String(value ?? '').trim();
  if (!submitted) return '';
  const seam = requireSlugSeam(data);
  if (typeof seam.assertSubmittedResourceSlug === 'function') {
    return seam.assertSubmittedResourceSlug(submitted);
  }
  if (!isValidSlug(submitted) || isReservedSlug(submitted)) {
    const error = new Error(SLUG_ERROR_MESSAGE);
    error.status = 400;
    throw error;
  }
  if (typeof seam.resourceSlugTaken === 'function' && seam.resourceSlugTaken(submitted)) {
    const error = new Error('该公开链接已被使用');
    error.status = 409;
    throw error;
  }
  return submitted;
}

function generateSlug({ kind, ruleType, data }) {
  try {
    return allocateSlug({
      prefix: resourceSlugPrefix(kind, ruleType),
      exists: (candidate) => slugTaken(data, candidate),
    });
  } catch (err) {
    if (err?.code === 'SLUG_COLLISION_EXHAUSTED') {
      const error = new Error('公开链接生成冲突过多，请稍后重试');
      error.status = 409;
      throw error;
    }
    throw err;
  }
}

export function extractJson(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return null;

  const candidates = [trimmed];
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) candidates.push(fence[1].trim());
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) candidates.push(trimmed.slice(start, end + 1));

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      /* 尝试下一个候选 */
    }
  }
  return null;
}

export function normalizeNewResource(raw, data = null) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = KINDS.includes(raw.kind) ? raw.kind : 'raw';
  const name =
    String(raw.name || '')
      .trim()
      .slice(0, 80) || 'AI 生成的配置';
  const ruleType =
    kind === 'rules' ? normalizeRuleType(String(raw.ruleType ?? raw.rule_type ?? '')) : '';
  /*
   * 显式提交且合法的 slug 原样保留：语法非法 400、命名空间冲突 409，
   * 不再自动追加 -2 后缀。未提交时由统一内核随机生成
   * `<prefix>-<8 位小写 base36>`（前缀随 kind/ruleType）。
   */
  const submitted = resolveSubmittedSlug(raw.slug, data);
  const slug = submitted || generateSlug({ kind, ruleType, data });
  const behavior = BEHAVIORS.includes(raw.behavior) ? raw.behavior : 'classical';
  const format = FORMATS.includes(raw.format) ? raw.format : 'text';
  const content = typeof raw.content === 'string' ? raw.content : '';
  return { name, slug, kind, ruleType, behavior, format, content };
}

export function normalizeProposal(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.content !== 'string' || !raw.content.trim()) return null;
  return {
    summary: String(raw.summary || '修改配置').slice(0, 200),
    content: raw.content,
  };
}

export function summarizeUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  return usage;
}

export function toLegacyResult(parsed, raw, { resource, usage, model, steps = [], data = null }) {
  const result = {
    reply: raw.trim(),
    proposal: null,
    newResource: null,
    actions: [],
    steps,
    model,
    usage: summarizeUsage(usage),
  };
  if (!parsed) return result;

  result.reply =
    typeof parsed.reply === 'string' && parsed.reply.trim() ? parsed.reply.trim() : '已完成。';
  result.proposal = normalizeProposal(parsed.proposal);
  if (!resource) result.newResource = normalizeNewResource(parsed.new_resource, data);
  return result;
}

export function makeBudgetInfo(
  budget,
  { rounds = 0, toolCalls = 0, elapsedMs = 0, stopReason = 'completed' } = {},
) {
  return {
    task: budget.task,
    label: budget.label,
    maxRounds: budget.maxRounds,
    maxToolCalls: budget.maxToolCalls,
    budgetMs: budget.budgetMs,
    declaredBudgetMs: budget.declaredBudgetMs,
    toolResultChars: budget.toolResultChars,
    capped: budget.capped,
    longTaskConfirmed: budget.longTaskConfirmed,
    rounds,
    toolCalls,
    elapsedMs,
    stopReason,
  };
}

function resolveProposal(actions, resource, legacy, parsed) {
  const updateAction = actions.find(
    (action) => action.type === 'update' && resource && action.resourceId === resource.id,
  );
  if (updateAction) return { summary: updateAction.summary, content: updateAction.content };
  return legacy ? normalizeProposal(parsed.proposal) : null;
}

function resolveNewResource(actions, resource, legacy, parsed, data) {
  const createAction = actions.find((action) => action.type === 'create');
  if (createAction) {
    return {
      name: createAction.name,
      slug: createAction.slug,
      kind: createAction.kind,
      ruleType: createAction.ruleType,
      behavior: createAction.behavior,
      format: createAction.format,
      content: createAction.content,
    };
  }
  return legacy && !resource ? normalizeNewResource(parsed.new_resource, data) : null;
}

export function finalizeAgentResult({
  finalText,
  ctx,
  resource,
  usage,
  model,
  steps,
  budget,
  data = null,
}) {
  const raw = String(finalText || '').trim();
  const parsed = extractJson(raw);
  const legacy = parsed && ('reply' in parsed || 'proposal' in parsed || 'new_resource' in parsed);
  const actions = ctx.actions || [];

  let reply = raw;
  if (legacy && typeof parsed.reply === 'string') reply = parsed.reply.trim();
  if (!reply) {
    reply = actions.length
      ? `已生成 ${actions.length} 个提案，请确认后再写入。`
      : '已完成检查，没有需要写入的改动。';
  }
  if (budget) reply = composeBudgetNotice(reply, budget);

  const result = {
    reply,
    proposal: null,
    newResource: null,
    actions,
    steps,
    model,
    usage: summarizeUsage(usage),
  };
  if (budget) result.budget = budget;

  result.proposal = resolveProposal(actions, resource, legacy, parsed);
  result.newResource = resolveNewResource(actions, resource, legacy, parsed, data);

  return result;
}
