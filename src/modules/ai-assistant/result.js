import {
  BEHAVIORS,
  FORMATS,
  KINDS,
  allocateResourceSlug,
  normalizeRuleType,
  resourceSlugTaken,
} from '../../resources.js';
import { ensureUnique, isReservedSlug, isValidSlug } from '../../shared/slug.js';
import { composeBudgetNotice } from './budgets.js';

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

export function normalizeNewResource(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = KINDS.includes(raw.kind) ? raw.kind : 'raw';
  const name =
    String(raw.name || '')
      .trim()
      .slice(0, 80) || 'AI 生成的配置';
  const ruleType =
    kind === 'rules' ? normalizeRuleType(String(raw.ruleType ?? raw.rule_type ?? '')) : '';
  /*
   * 显式提交的 slug 合法且非保留字时只做命名空间去重；否则由统一内核
   * 按名称生成（前缀随 kind/ruleType，id=nextResourceId）。不再使用
   * ai-<timestamp36> 这类时间戳回退。
   */
  let slug = String(raw.slug || '').trim();
  if (!isValidSlug(slug) || isReservedSlug(slug)) {
    slug = allocateResourceSlug({ name, kind, ruleType });
  } else {
    slug = ensureUnique(slug, (candidate) => resourceSlugTaken(candidate), {
      maxLength: 56,
    });
  }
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

export function toLegacyResult(parsed, raw, { resource, usage, model, steps = [] }) {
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
  if (!resource) result.newResource = normalizeNewResource(parsed.new_resource);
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

export function finalizeAgentResult({ finalText, ctx, resource, usage, model, steps, budget }) {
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

  const updateAction = actions.find(
    (action) => action.type === 'update' && resource && action.resourceId === resource.id,
  );
  if (updateAction) {
    result.proposal = { summary: updateAction.summary, content: updateAction.content };
  } else if (legacy) {
    result.proposal = normalizeProposal(parsed.proposal);
  }

  const createAction = actions.find((action) => action.type === 'create');
  if (createAction) {
    result.newResource = {
      name: createAction.name,
      slug: createAction.slug,
      kind: createAction.kind,
      ruleType: createAction.ruleType,
      behavior: createAction.behavior,
      format: createAction.format,
      content: createAction.content,
    };
  } else if (legacy && !resource) {
    result.newResource = normalizeNewResource(parsed.new_resource);
  }

  return result;
}
