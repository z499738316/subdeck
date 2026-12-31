/*
 * 运行主循环（Phase 1 批次 2）：模型 → 工具 → 模型 … 直到最终回答或终止。
 * - 轮次与工具次数先占后用：每次调用发起前同步加一并与上限比较，被拒分发同样计数（T5-01）；
 * - Token 维度：每次模型调用前按「已报告用量 + 下一次输入预估」判定，max_tokens 必带（T5-02）；
 * - 时长：单次调用超时取 min(单次超时, 剩余时长)；总时长定时器在 runner 启动（T5-03）；
 * - 每轮并行工具调用上限 MAX_TOOL_CALLS_PER_ROUND，超出的不执行、按失败结果交还模型并计数；
 * - 任何异常向上抛给 runner 的统一收尾；本文件不写终态。
 */
import {
  HISTORY_MAX_TURNS,
  MAX_TOOL_CALLS_PER_ROUND,
  MESSAGE_MAX_CHARS,
  MODEL_CALL_TIMEOUT_MS,
  MODEL_OUTPUT_MAX_TOKENS,
  estimateTokens,
} from './constants.js';
import { buildSystemPrompt } from './prompts.js';
import { callModel, type ModelOutcome } from './model-call.js';
import { executeToolCall } from './tool-call.js';
import { accumulateRunUsage, bumpRunToolCalls, sanitizeJsonPayload } from './store.js';
import { DIAGNOSIS_MAX_CHARS } from './constants.js';
import { sanitizeString, stripControlChars } from '../../../shared/version-redaction.js';
import { BudgetExceededError, RunAbortedError } from './types.js';
import type { FinalAnswer } from './types.js';
import type { RuntimeContext } from './types.js';
import type { ToolRiskMix } from './constants.js';
import { emit, type LiveRun } from './run-state.js';

export type ContextMessage = Record<string, unknown>;

export type { FinalAnswer } from './types.js';

export interface RunPreparation {
  agentPrompt: string;
  history: Array<{ role: string; content: string }>;
  userContent: string;
  allowedTools: readonly string[];
  toolDefinitions: Array<Record<string, unknown>>;
  /** 角色可见工具集合的 risk 分布（A7 修复：安全块文案分支输入）。 */
  toolRiskMix: ToolRiskMix;
  /** 可见工具集合是否含 ≥1 个外部 MCP 工具（仅此时注入 SYSTEM_EXTERNAL_MCP_NOTE）。 */
  hasExternalTools?: boolean;
}

/** 历史窗口：最近 HISTORY_MAX_TURNS 往复（完整消息为单位），只带 user / assistant / clarification 纯文本。 */
export function buildContext(prep: RunPreparation): ContextMessage[] {
  const history = prep.history.slice(-(HISTORY_MAX_TURNS * 2));
  const messages: ContextMessage[] = [
    {
      role: 'system',
      content: buildSystemPrompt(prep.agentPrompt, {
        hasHistory: history.length > 0,
        toolRiskMix: prep.toolRiskMix,
        hasKnowledgeTool: prep.allowedTools.includes('search_knowledge'),
        hasExternalTools: prep.hasExternalTools === true,
      }),
    },
  ];
  for (const item of history) {
    if (item.role === 'user') messages.push({ role: 'user', content: item.content });
    else if (item.role === 'assistant') messages.push({ role: 'assistant', content: item.content });
    else if (item.role === 'clarification')
      messages.push({ role: 'assistant', content: item.content });
  }
  messages.push({ role: 'user', content: prep.userContent });
  return messages;
}

function throwIfAborted(live: LiveRun): void {
  if (live.controller.signal.aborted) throw new RunAbortedError();
}

function remainingMs(ctx: RuntimeContext, live: LiveRun): number {
  return live.budget.durationSeconds * 1000 - (ctx.now() - live.startedAt);
}

/** 模型调用前的预算判定与占用（同步段，占用与发起之间无 await）。 */
function reserveRound(
  ctx: RuntimeContext,
  live: LiveRun,
  messages: ContextMessage[],
): { maxTokens: number; timeoutMs: number } {
  if (live.rounds + 1 > live.budget.rounds) throw new BudgetExceededError(['rounds']);
  const estInput = estimateTokens(JSON.stringify(messages));
  const remainingTokens = live.budget.maxTokens - live.tokensIn - live.tokensOut - estInput;
  if (remainingTokens <= 0) {
    throw new BudgetExceededError(['maxTokens'], live.tokensIn + live.tokensOut + estInput);
  }
  const timeoutMs = Math.min(MODEL_CALL_TIMEOUT_MS, remainingMs(ctx, live));
  if (timeoutMs <= 0) throw new BudgetExceededError(['durationSeconds']);
  live.rounds += 1;
  return { maxTokens: Math.min(MODEL_OUTPUT_MAX_TOKENS, remainingTokens), timeoutMs };
}

/** 用量入账（T5-02-5 / T9-04）：累计到运行（内存 + usage_json 明细）并汇入消耗统计（scope=workbench，不占网关预算）。 */
function accountUsage(ctx: RuntimeContext, live: LiveRun, usage: ModelOutcome['usage']): void {
  live.tokensIn += usage.tokensIn;
  live.tokensOut += usage.tokensOut;
  if (usage.estimated) live.usageEstimated = true;
  try {
    ctx.recordUsage({
      agentId: live.agentId,
      tokensIn: usage.tokensIn,
      tokensOut: usage.tokensOut,
      cost: 0,
      costUnknown: true,
      estimated: usage.estimated,
      now: ctx.now(),
    });
  } catch {
    ctx.warn('ai.workbench 用量汇入失败', { runId: live.runId, round: live.rounds });
  }
  try {
    accumulateRunUsage(
      ctx.db,
      live.runId,
      {
        tokensIn: usage.tokensIn,
        tokensOut: usage.tokensOut,
        cost: 0,
        roundsDelta: 1,
        toolCallsDelta: 0,
      },
      {
        round: live.rounds,
        tokensIn: usage.tokensIn,
        tokensOut: usage.tokensOut,
        estimated: usage.estimated,
      },
    );
  } catch {
    ctx.warn('ai.run 用量明细落库失败', { runId: live.runId, round: live.rounds });
  }
}

/** 澄清候选 / 提示语：模型输出落库前脱敏（T9-03-2），长度受限；id 只保留短安全标量。 */
/**
 * 澄清候选净化（批次 4 返工 M-4）：名称/类型先剥 C0/DEL/零宽/双向控制字符（T17-09
 * 「所见非所发」），名称上限收紧到 60 字；剥离后名称为空的候选丢弃（不足 5 个按实际）。
 */
function sanitizeCandidates(items: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(items)) return [];
  const cleaned: Array<Record<string, unknown>> = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const name = stripControlChars(sanitizeString(String(record.name ?? '')))
      .slice(0, 60)
      .trim();
    if (name === '') continue;
    const rawId = String(record.id ?? '');
    cleaned.push({
      type: stripControlChars(sanitizeString(String(record.type ?? ''))).slice(0, 32),
      id: /^[A-Za-z0-9_.:-]{0,64}$/.test(rawId) ? rawId : '',
      name,
      open: true,
    });
    if (cleaned.length >= 5) break;
  }
  return cleaned;
}

/** 诊断结论：模型输出整对象落库前结构化脱敏 + 复扫（有残留丢弃）+ 体积上限（T9-03-2）。 */
function sanitizeDiagnosis(value: unknown): Record<string, unknown> | null {
  const serialized = sanitizeJsonPayload(value);
  if (serialized === undefined || serialized.length > DIAGNOSIS_MAX_CHARS) return null;
  return JSON.parse(serialized) as Record<string, unknown>;
}

/** 解析最终回答：澄清 / 诊断结构化字段解析失败一律降级为纯文本（01 §4.3）；落库字段一律先脱敏。 */
export function classifyFinal(content: string): FinalAnswer {
  const fallback: FinalAnswer = {
    kind: 'answer',
    text: content.slice(0, MESSAGE_MAX_CHARS),
    candidates: [],
    diagnosis: null,
  };
  const trimmed = content.trim();
  if (!trimmed.startsWith('{')) return fallback;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return fallback;
  }
  const clarification = parsed.clarification as
    { prompt?: unknown; candidates?: unknown } | null | undefined;
  if (clarification && Array.isArray(clarification.candidates)) {
    const candidates = sanitizeCandidates(clarification.candidates);
    if (candidates.length === 0) return fallback;
    const prompt = sanitizeString(String(clarification.prompt ?? '')).slice(0, 2000);
    return {
      kind: 'clarification',
      text: prompt || '请在以下对象中选择',
      candidates,
      diagnosis: null,
    };
  }
  const diagnosis = parsed.diagnosis as { conclusion?: unknown } | null | undefined;
  if (diagnosis && typeof diagnosis.conclusion === 'string') {
    return {
      kind: 'answer',
      text: diagnosis.conclusion.slice(0, MESSAGE_MAX_CHARS),
      candidates: [],
      diagnosis: sanitizeDiagnosis(diagnosis),
    };
  }
  return fallback;
}

/** 一轮内的工具调用：先占后用，超并行上限的按失败结果交还并计数；返回 tool 角色消息。 */
async function runToolCalls(
  ctx: RuntimeContext,
  live: LiveRun,
  outcome: ModelOutcome,
  allowedTools: readonly string[],
): Promise<ContextMessage[]> {
  const toolMessages: ContextMessage[] = [];
  for (let index = 0; index < outcome.toolCalls.length; index += 1) {
    throwIfAborted(live);
    if (live.toolCalls + 1 > live.budget.toolCalls) throw new BudgetExceededError(['toolCalls']);
    live.toolCalls += 1;
    persistToolCalls(ctx, live);
    const toolCallId = `r${live.rounds}:c${live.toolCalls}`;
    const call = outcome.toolCalls[index];
    if (index >= MAX_TOOL_CALLS_PER_ROUND) {
      toolMessages.push({
        role: 'tool',
        tool_call_id: toolCallId,
        content: '{"failure":"parallel_limit"}',
      });
      continue;
    }
    const result = await executeToolCall(ctx, live, { ...call, toolCallId, allowedTools });
    toolMessages.push({ role: 'tool', tool_call_id: toolCallId, content: result.content });
  }
  return toolMessages;
}

/** 工具次数随调用落库（失败只告警，终态 transitionFields 以内存计数兜底对齐）。 */
function persistToolCalls(ctx: RuntimeContext, live: LiveRun): void {
  try {
    bumpRunToolCalls(ctx.db, live.runId, 1);
  } catch {
    ctx.warn('ai.run 工具次数落库失败', { runId: live.runId });
  }
}

/** assistant 消息的 tool_calls[].id 与随后 tool 消息的 tool_call_id 同一序号规则（r{轮次}:c{调用序号}）。 */
function assistantWithTools(live: LiveRun, outcome: ModelOutcome): ContextMessage {
  const first = live.toolCalls + 1;
  return {
    role: 'assistant',
    content: outcome.content || '',
    tool_calls: outcome.toolCalls.map((call, index) => ({
      id: `r${live.rounds}:c${first + index}`,
      type: 'function',
      function: { name: call.name, arguments: call.argsRaw },
    })),
  };
}

/** 主循环：返回最终回答；预算超限、上游错误、工具连续失败等以异常抛出，由 runner 统一收尾。 */
export async function runRounds(
  ctx: RuntimeContext,
  live: LiveRun,
  prep: RunPreparation,
): Promise<FinalAnswer> {
  const messages = buildContext(prep);
  for (;;) {
    throwIfAborted(live);
    const { maxTokens, timeoutMs } = reserveRound(ctx, live, messages);
    emit(ctx, live, 'run.round', { round: live.rounds, limit: live.budget.rounds });
    const outcome = await callModel(ctx, {
      model: live.model,
      messages,
      tools: prep.toolDefinitions,
      maxTokens,
      timeoutMs,
      signal: live.controller.signal,
    });
    throwIfAborted(live);
    accountUsage(ctx, live, outcome.usage);
    if (outcome.content) {
      live.partial = outcome.content;
      emit(ctx, live, 'message.delta', {
        round: live.rounds,
        delta: outcome.content.slice(0, MESSAGE_MAX_CHARS),
      });
    }
    if (outcome.toolCalls.length === 0) {
      const final = classifyFinal(outcome.content);
      if (final.kind === 'clarification') {
        emit(ctx, live, 'clarification', { candidates: final.candidates });
      }
      return final;
    }
    messages.push(assistantWithTools(live, outcome));
    messages.push(...(await runToolCalls(ctx, live, outcome, prep.allowedTools)));
  }
}

export { remainingMs };
