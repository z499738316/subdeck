import { BEHAVIORS, FORMATS } from '../b3b/resources/constants.js';
import { normalizeRuleType } from '../legado/rules/index.js';
import {
  allocateSlug,
  isReservedSlug,
  isValidSlug,
  resourceSlugPrefix,
} from '../../shared/slug.js';
import { newResourceKindError } from '../ai-tools/definitions/admin.js';
import { composeBudgetNotice } from './budgets.js';

const SLUG_ERROR_MESSAGE = '公开链接只能包含小写字母、数字和短横线，且不超过 56 个字符';
const RESULT_DATA_REQUIRED = 'AI 结果数据未注入：3.0 组合根必须提供 slug seam';
const KIND_ERROR_CODE = 'AI_NEW_RESOURCE_KIND_INVALID';

/** slug seam 视图：requireSlugSeam 只要求至少提供一个能力。 */
type SlugSeam = {
  resourceSlugTaken?: (slug: string) => unknown;
  assertSubmittedResourceSlug?: (value: string) => unknown;
};

/** JSON 对象视图：extractJson 只接受非数组对象。 */
type ParsedJson = Record<string, unknown>;

/** 新建资源提案视图（finalizeAgentResult 的 newResource）。 */
type NewResource = {
  name: string;
  slug: string;
  kind: string;
  ruleType: string;
  behavior: string;
  format: string;
  content: string;
};

/** 修改提案视图。 */
type Proposal = {
  summary: string;
  content: string;
};

/** 工具动作视图：动作由 ai-tools handler 构造，结果整备按既有字段读取（成功动作必带 summary/content 或 create 字段）。 */
type ActionLike = {
  type?: unknown;
  resourceId?: unknown;
  summary: string;
  content: string;
  name: string;
  slug: string;
  kind: string;
  ruleType: string;
  behavior: string;
  format: string;
  [key: string]: unknown;
};

/** 预算视图：makeBudgetInfo 入参（getAiTaskBudget 的运行时输出）。 */
type BudgetLike = {
  task?: unknown;
  label?: unknown;
  maxRounds: number;
  maxToolCalls: number;
  budgetMs: number;
  declaredBudgetMs?: unknown;
  toolResultChars?: unknown;
  capped?: unknown;
  longTaskConfirmed?: unknown;
};

/** 预算统计入参。 */
type BudgetStop = {
  rounds?: number;
  toolCalls?: number;
  elapsedMs?: number;
  stopReason?: string;
};

/** 预算信息输出（字段顺序与 base 一致）。 */
type BudgetInfoOutput = {
  task: unknown;
  label: unknown;
  maxRounds: number;
  maxToolCalls: number;
  budgetMs: number;
  declaredBudgetMs: unknown;
  toolResultChars: unknown;
  capped: unknown;
  longTaskConfirmed: unknown;
  rounds: number;
  toolCalls: number;
  elapsedMs: number;
  stopReason: string;
};

/** legacy 单次 JSON 回复结果。 */
type LegacyResult = {
  reply: string;
  proposal: Proposal | null;
  newResource: NewResource | null;
  actions: unknown[];
  steps: unknown;
  model: unknown;
  usage: unknown;
  budget?: unknown;
};

/** agent 结果（finalizeAgentResult 返回值）。 */
type AgentResult = {
  reply: string;
  proposal: Proposal | null;
  newResource: NewResource | null;
  actions: ActionLike[];
  steps: unknown;
  model: unknown;
  usage: unknown;
  budget?: unknown;
};

/** 3.0 组合根必须注入 slug seam；缺失即 fail-closed，不再懒加载旧 slug service。 */
function requireSlugSeam(data: unknown) {
  // 边界：data 是组合根注入的 tool data seam，只探测既有两个可选能力。
  const seam = data as SlugSeam | null | undefined;
  if (
    typeof seam?.resourceSlugTaken === 'function' ||
    typeof seam?.assertSubmittedResourceSlug === 'function'
  ) {
    return seam as SlugSeam;
  }
  throw new Error(RESULT_DATA_REQUIRED);
}

function slugTaken(data: unknown, candidate: string): boolean {
  const seam = requireSlugSeam(data);
  if (typeof seam.resourceSlugTaken === 'function')
    return Boolean(seam.resourceSlugTaken(candidate));
  try {
    // 边界：requireSlugSeam 已确认至少提供一个能力；缺少该方法时保持 base 的 TypeError。
    (seam.assertSubmittedResourceSlug as (value: string) => unknown)(candidate);
    return false;
  } catch (err) {
    // 异常对象边界：catch 变量按 unknown 收窄，只读取既有 status 判定字段。
    if ((err as { status?: unknown })?.status === 409) return true;
    throw err;
  }
}

function resolveSubmittedSlug(value: unknown, data: unknown) {
  const submitted = String(value ?? '').trim();
  if (!submitted) return '';
  const seam = requireSlugSeam(data);
  if (typeof seam.assertSubmittedResourceSlug === 'function') {
    // 边界：slug seam 校验通过时返回归一后的 slug 字符串（b5a/组合根契约）。
    return seam.assertSubmittedResourceSlug(submitted) as string;
  }
  if (!isValidSlug(submitted) || isReservedSlug(submitted)) {
    const error: Error & { status?: number } = new Error(SLUG_ERROR_MESSAGE);
    error.status = 400;
    throw error;
  }
  if (typeof seam.resourceSlugTaken === 'function' && seam.resourceSlugTaken(submitted)) {
    const error: Error & { status?: number } = new Error('该公开链接已被使用');
    error.status = 409;
    throw error;
  }
  return submitted;
}

function generateSlug({ kind, ruleType, data }: { kind: string; ruleType: string; data: unknown }) {
  try {
    return allocateSlug({
      prefix: resourceSlugPrefix(kind, ruleType),
      exists: (candidate) => slugTaken(data, candidate),
    });
  } catch (err) {
    // 异常对象边界：只读取既有错误码判定字段。
    if ((err as { code?: unknown } | null | undefined)?.code === 'SLUG_COLLISION_EXHAUSTED') {
      const error: Error & { status?: number } = new Error('公开链接生成冲突过多，请稍后重试');
      error.status = 409;
      throw error;
    }
    throw err;
  }
}

export function extractJson(text: unknown): ParsedJson | null {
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
      // 边界：模型输出 JSON，只接受非数组对象（下游按对象字段读取）。
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as ParsedJson;
      }
    } catch {
      /* 尝试下一个候选 */
    }
  }
  return null;
}

/** 新建资源入参视图：字段来自模型 JSON，读取前保留 unknown。 */
type NewResourceInput = {
  kind?: unknown;
  name?: unknown;
  ruleType?: unknown;
  rule_type?: unknown;
  slug?: unknown;
  behavior?: unknown;
  format?: unknown;
  content?: unknown;
};

function newResourceKindFailure(rawKind: unknown) {
  const message = newResourceKindError(rawKind);
  if (!message) return null;
  const error: Error & { code?: string; status?: number } = new Error(message);
  error.code = KIND_ERROR_CODE;
  error.status = 400;
  return error;
}

function kindFailureMessage(err: unknown) {
  const view = err as { code?: unknown; message?: unknown } | null | undefined;
  if (view?.code !== KIND_ERROR_CODE) return '';
  return String(view.message || '');
}

export function normalizeNewResource(raw: unknown, data: unknown = null): NewResource | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as NewResourceInput;
  const kindFailure = newResourceKindFailure(value.kind);
  if (kindFailure) throw kindFailure;
  const kind = value.kind as string;
  const name =
    String(value.name || '')
      .trim()
      .slice(0, 80) || 'AI 生成的配置';
  // 边界：normalizeRuleType 为 10e JS（checkJs:false），运行期返回 RULE_TYPES 之一。
  const ruleType =
    kind === 'rules'
      ? (normalizeRuleType(String(value.ruleType ?? value.rule_type ?? '')) as string)
      : '';
  /*
   * 显式提交且合法的 slug 原样保留：语法非法 400、命名空间冲突 409，
   * 不再自动追加 -2 后缀。未提交时由统一内核随机生成
   * `<prefix>-<8 位小写 base36>`（前缀随 kind/ruleType）。
   */
  const submitted = resolveSubmittedSlug(value.slug, data);
  const slug = submitted || generateSlug({ kind, ruleType, data });
  const rawBehavior = value.behavior as string;
  const behavior = BEHAVIORS.includes(rawBehavior) ? rawBehavior : 'classical';
  const rawFormat = value.format as string;
  const format = FORMATS.includes(rawFormat) ? rawFormat : 'text';
  const content = typeof value.content === 'string' ? value.content : '';
  return { name, slug, kind, ruleType, behavior, format, content };
}

export function normalizeProposal(raw: unknown): Proposal | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as { content?: unknown; summary?: unknown };
  if (typeof value.content !== 'string' || !value.content.trim()) return null;
  return {
    summary: String(value.summary || '修改配置').slice(0, 200),
    content: value.content,
  };
}

export function summarizeUsage(usage: unknown) {
  if (!usage || typeof usage !== 'object') return null;
  return usage;
}

/** legacy 结果入参。 */
type LegacyResultInput = {
  resource?: unknown;
  usage?: unknown;
  model?: unknown;
  steps?: unknown;
  data?: unknown;
};

export function toLegacyResult(
  parsed: ParsedJson | null,
  raw: string,
  { resource, usage, model, steps = [], data = null }: LegacyResultInput,
): LegacyResult {
  const result: LegacyResult = {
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
  if (!resource) {
    try {
      result.newResource = normalizeNewResource(parsed.new_resource, data);
    } catch (err) {
      const message = kindFailureMessage(err);
      if (!message) throw err;
      result.reply = message;
    }
  }
  return result;
}

export function makeBudgetInfo(
  budget: BudgetLike,
  { rounds = 0, toolCalls = 0, elapsedMs = 0, stopReason = 'completed' }: BudgetStop = {},
): BudgetInfoOutput {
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

function resolveProposal(
  actions: ActionLike[],
  resource: unknown,
  legacy: unknown,
  parsed: ParsedJson | null,
) {
  const updateAction = actions.find(
    (action) =>
      action.type === 'update' &&
      resource &&
      action.resourceId === (resource as { id?: unknown }).id,
  );
  if (updateAction) return { summary: updateAction.summary, content: updateAction.content };
  return legacy ? normalizeProposal(parsed?.proposal) : null;
}

type NewResourceOutcome = { newResource: NewResource | null; error?: string };

function resolveNewResource(
  actions: ActionLike[],
  resource: unknown,
  legacy: unknown,
  parsed: ParsedJson | null,
  data: unknown,
): NewResourceOutcome {
  const createAction = actions.find((action) => action.type === 'create');
  if (createAction) {
    return {
      newResource: {
        name: createAction.name,
        slug: createAction.slug,
        kind: createAction.kind,
        ruleType: createAction.ruleType,
        behavior: createAction.behavior,
        format: createAction.format,
        content: createAction.content,
      },
    };
  }
  if (!legacy || resource) return { newResource: null };
  try {
    return { newResource: normalizeNewResource(parsed?.new_resource, data) };
  } catch (err) {
    const error = kindFailureMessage(err);
    if (!error) throw err;
    return { newResource: null, error };
  }
}

/** finalizeAgentResult 入参（ctx 只读取 actions）。 */
type FinalizeInput = {
  finalText?: unknown;
  ctx: { actions?: unknown };
  resource?: unknown;
  usage?: unknown;
  model?: unknown;
  steps?: unknown;
  budget?: {
    task?: unknown;
    stopReason?: unknown;
    maxRounds: number;
    maxToolCalls: number;
    budgetMs: number;
  } | null;
  data?: unknown;
};

export function finalizeAgentResult({
  finalText,
  ctx,
  resource,
  usage,
  model,
  steps,
  budget,
  data = null,
}: FinalizeInput): AgentResult {
  const raw = String(finalText || '').trim();
  const parsed = extractJson(raw);
  const legacy = parsed && ('reply' in parsed || 'proposal' in parsed || 'new_resource' in parsed);
  // 边界：ctx.actions 由 createAiToolContext 初始化为数组，handler 只 push 提案动作。
  const actions = (ctx.actions || []) as ActionLike[];
  const newResource = resolveNewResource(actions, resource, legacy, parsed, data);

  let reply = raw;
  if (parsed && legacy && typeof parsed.reply === 'string') reply = parsed.reply.trim();
  if (newResource.error) reply = newResource.error;
  if (!reply) {
    reply = actions.length
      ? `已生成 ${actions.length} 个提案，请确认后再写入。`
      : '已完成检查，没有需要写入的改动。';
  }
  if (budget && budget.stopReason !== 'error') reply = composeBudgetNotice(reply, budget);

  const result: AgentResult = {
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
  result.newResource = newResource.newResource;

  return result;
}
