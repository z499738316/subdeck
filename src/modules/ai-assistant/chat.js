import { HttpError } from '../../infra/errors.js';
import {
  AI_TOOL_SPECS,
  createAiToolContext,
  describeToolCall,
  executeAiTool,
  summarizeToolResult,
  toolLabel,
} from '../ai-tools/core.js';
import { BUDGET_STOP_TEXT, getAiTaskBudget, normalizeAiTask, toolResultLimit } from './budgets.js';
import { runLegacyAiChat } from './legacy.js';
import { buildSystemPrompt } from './prompt.js';
import { extractJson, finalizeAgentResult, makeBudgetInfo } from './result.js';
import { AGENT_REQUEST_TIMEOUT_MS, addUsage, isToolsUnsupported } from './chat-client.js';

const MAX_HISTORY = 24;
const MAX_MESSAGE_CHARS = 12000;

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  throw clientAbortError();
}

function clientAbortError(cause = null) {
  if (cause?.code === 'CLIENT_ABORTED') return cause;
  const error = new Error('客户端已断开');
  error.code = 'CLIENT_ABORTED';
  return error;
}

function sanitizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter(
      (m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string',
    )
    .slice(-MAX_HISTORY)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_MESSAGE_CHARS) }));
}

async function requestFinalAnswer(conversation, deadline, { client, signal, clock }) {
  const remaining = deadline - clock();
  if (remaining < 5000) return '';
  try {
    throwIfAborted(signal);
    const response = await client.callChatCompletions({
      messages: [
        ...conversation,
        {
          role: 'user',
          content: '请根据以上工具结果，用中文给出最终答复。不要再调用工具。',
        },
      ],
      timeoutMs: Math.min(60000, remaining),
      signal,
    });
    return response.content || '';
  } catch (err) {
    if (err?.code === 'CLIENT_ABORTED' || signal?.aborted) throw clientAbortError(err);
    return '';
  }
}

async function requestAgentResponse({ conversation, deadline, round, usedTools, context }) {
  const { client, signal, clock } = context;
  const remaining = deadline - clock();
  if (remaining < 5000) return { stopReason: 'time' };
  throwIfAborted(signal);

  try {
    const response = await client.callChatCompletions({
      messages: conversation,
      tools: AI_TOOL_SPECS,
      toolChoice: 'auto',
      timeoutMs: Math.min(AGENT_REQUEST_TIMEOUT_MS, remaining),
      signal,
    });
    return { response };
  } catch (err) {
    if (err?.code === 'CLIENT_ABORTED' || signal?.aborted) throw clientAbortError(err);
    if (!usedTools && round === 0 && isToolsUnsupported(err)) {
      return { legacyFallback: true };
    }
    if (usedTools) {
      const fallback = await requestFinalAnswer(conversation, deadline, context);
      return {
        stopReason: 'error',
        finalText:
          fallback ||
          `工具已经执行，但生成最终说明时模型请求失败：${err.message}。已生成的提案仍可在下方确认。`,
      };
    }
    throw err;
  }
}

function toOpenAiToolCall(call) {
  return {
    id: call.id,
    type: 'function',
    function: { name: call.name, arguments: call.arguments },
  };
}

async function executeToolCalls({ calls, conversation, ctx, budget, steps, run, context }) {
  const { signal, clock } = context;
  for (const call of calls) {
    throwIfAborted(signal);
    if (ctx.toolCalls >= budget.maxToolCalls) {
      conversation.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify({
          ok: false,
          error_code: 'tool_budget_exhausted',
          error: '工具调用次数已达上限，请直接总结现有结果',
        }),
      });
      if (!run.stopReason) run.stopReason = 'tool_calls';
      continue;
    }

    const started = clock();
    let result;
    try {
      result = await executeAiTool(call.name, call.arguments, ctx);
    } catch (err) {
      result = { ok: false, error_code: 'tool_failed', error: err.message };
    }
    throwIfAborted(signal);
    let resultText = JSON.stringify(result);
    const limit = toolResultLimit(budget, call.name);
    const truncated = resultText.length > limit;
    if (truncated) {
      resultText = `${resultText.slice(0, limit)}\n…（工具结果已截断）`;
    }
    conversation.push({ role: 'tool', tool_call_id: call.id, content: resultText });

    const args = extractJson(call.arguments) || {};
    steps.push({
      name: call.name,
      label: toolLabel(call.name),
      detail: describeToolCall(call.name, args),
      ok: result?.ok !== false,
      summary: summarizeToolResult(call.name, result),
      durationMs: clock() - started,
      truncated,
      errorCode: result?.error_code || '',
    });
  }
}

function appendBudgetLimitStep(steps, budget, stopReason) {
  if (!['rounds', 'tool_calls', 'time', 'error'].includes(stopReason)) return;
  const reasonLabel = BUDGET_STOP_TEXT[stopReason] || '预算已达上限';
  steps.push({
    name: 'limit',
    label: '工具预算',
    detail: `${budget.maxRounds} 轮 / ${budget.maxToolCalls} 次调用 / ${Math.round(
      budget.budgetMs / 1000,
    )}s`,
    ok: true,
    summary: `${reasonLabel}，基于现有结果收尾`,
    durationMs: 0,
    truncated: false,
    errorCode: `budget_${stopReason}`,
  });
}

function applyAgentResponse({ response, conversation, run }) {
  run.usage = addUsage(run.usage, response.usage);
  if (response.model) run.model = response.model;

  const calls = response.toolCalls || [];
  if (!calls.length) {
    run.finalText = response.content;
    if (!run.stopReason) run.stopReason = 'completed';
    return { done: true };
  }

  run.usedTools = true;
  conversation.push({
    role: 'assistant',
    content: response.content || '',
    tool_calls: calls.map(toOpenAiToolCall),
  });
  return { calls };
}

function runLegacyFallback({
  cleanMessages,
  resource,
  content,
  desiredKind,
  steps,
  taskKey,
  budget,
  context,
}) {
  return runLegacyAiChat({
    cleanMessages,
    resource,
    content,
    desiredKind,
    steps,
    task: taskKey,
    budget,
    client: context.client,
    data: context.data,
    clock: context.clock,
    signal: context.signal,
  });
}

async function runAgentRound(args, round, run) {
  const { budget, conversation, deadline, ctx, steps, context } = args;
  throwIfAborted(context.signal);
  run.roundsUsed = round + 1;
  const outcome = await requestAgentResponse({
    conversation,
    deadline,
    round,
    usedTools: run.usedTools,
    context,
  });
  if (outcome.legacyFallback) {
    return { legacyResult: await runLegacyFallback({ ...args, context }) };
  }
  if (outcome.stopReason) {
    run.stopReason = outcome.stopReason;
    run.finalText = outcome.finalText || '';
    return { done: true };
  }
  const applied = applyAgentResponse({ response: outcome.response, conversation, run });
  if (applied.done) return { done: true };
  await executeToolCalls({
    calls: applied.calls,
    conversation,
    ctx,
    budget,
    steps,
    run,
    context,
  });
  return {};
}

async function runAgentLoop(args) {
  const run = {
    usage: null,
    model: '',
    finalText: '',
    usedTools: false,
    roundsUsed: 0,
    stopReason: '',
  };
  for (let round = 0; round < args.budget.maxRounds; round += 1) {
    const step = await runAgentRound(args, round, run);
    if (step.legacyResult) return { legacyResult: step.legacyResult };
    if (step.done) break;
  }
  return finishAgentRun(args, run);
}

async function finishAgentRun(args, run) {
  const { conversation, deadline, context } = args;
  if (!run.stopReason) run.stopReason = 'rounds';
  if (run.stopReason === 'completed') run.roundsUsed = run.roundsUsed || 1;
  if (!run.finalText) run.finalText = await requestFinalAnswer(conversation, deadline, context);
  return run;
}

/**
 * @param {object} options
 * @param {object} options.client { callChatCompletions }
 * @param {object} [options.data] ai-tools 数据 seam
 * @param {object} [options.io] ai-tools fetch/signal 注入端口（默认生产全局 fetch）
 * @param {AbortSignal} [options.signal] 客户端断开信号
 * @param {Function} [options.clock] 时钟注入
 * @param {Function} [options.getSetting] 预算读取设置
 */
function validateChatClient(client) {
  if (!client || typeof client.callChatCompletions !== 'function') {
    throw new Error('runAiChat 需要注入 chat client');
  }
}

function sanitizeChatMessages(messages, signal) {
  const cleanMessages = sanitizeMessages(messages);
  if (!cleanMessages.length) throw new HttpError(400, '消息不能为空');
  throwIfAborted(signal);
  return cleanMessages;
}

export async function runAiChat({
  messages,
  resource,
  content,
  desiredKind,
  task,
  client,
  data = null,
  io = {},
  signal = null,
  clock = Date.now,
  getSetting = null,
}) {
  validateChatClient(client);
  const cleanMessages = sanitizeChatMessages(messages, signal);

  const taskKey = normalizeAiTask(task);
  const budget = getAiTaskBudget(taskKey, { getSetting });
  const startedAt = clock();
  const ctx = createAiToolContext({ resource, content, data, io });
  const system = buildSystemPrompt({ resource, content, desiredKind, agent: true, task: taskKey });
  const conversation = [{ role: 'system', content: system }, ...cleanMessages];
  const deadline = startedAt + budget.budgetMs;
  const steps = [];
  const context = { client, data, signal, clock };

  const run = await runAgentLoop({
    cleanMessages,
    resource,
    content,
    desiredKind,
    taskKey,
    budget,
    ctx,
    conversation,
    deadline,
    steps,
    context,
  });
  if (run.legacyResult) return run.legacyResult;

  appendBudgetLimitStep(steps, budget, run.stopReason);

  const budgetInfo = makeBudgetInfo(budget, {
    rounds: run.roundsUsed,
    toolCalls: ctx.toolCalls,
    elapsedMs: clock() - startedAt,
    stopReason: run.stopReason,
  });
  return finalizeAgentResult({
    finalText: run.finalText,
    ctx,
    resource,
    usage: run.usage,
    model: run.model,
    steps,
    budget: budgetInfo,
    data,
  });
}
