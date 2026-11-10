import { HttpError } from '../../errors.js';
import {
  AI_TOOL_SPECS,
  createAiToolContext,
  describeToolCall,
  executeAiTool,
  summarizeToolResult,
  toolLabel,
} from '../ai-tools/service.js';
import { BUDGET_STOP_TEXT, getAiTaskBudget, normalizeAiTask, toolResultLimit } from './budgets.js';
import { runLegacyAiChat } from './legacy.js';
import { buildSystemPrompt } from './prompt.js';
import { extractJson, finalizeAgentResult, makeBudgetInfo } from './result.js';
import {
  AGENT_REQUEST_TIMEOUT_MS,
  addUsage,
  callChatCompletions,
  isToolsUnsupported,
} from './upstream.js';

const MAX_HISTORY = 24;
const MAX_MESSAGE_CHARS = 12000;

function sanitizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter(
      (m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string',
    )
    .slice(-MAX_HISTORY)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_MESSAGE_CHARS) }));
}

async function requestFinalAnswer(conversation, deadline) {
  const remaining = deadline - Date.now();
  if (remaining < 5000) return '';
  try {
    const response = await callChatCompletions({
      messages: [
        ...conversation,
        {
          role: 'user',
          content: '请根据以上工具结果，用中文给出最终答复。不要再调用工具。',
        },
      ],
      timeoutMs: Math.min(60000, remaining),
    });
    return response.content || '';
  } catch {
    return '';
  }
}

async function requestAgentResponse({ conversation, deadline, round, usedTools }) {
  const remaining = deadline - Date.now();
  if (remaining < 5000) return { stopReason: 'time' };

  try {
    const response = await callChatCompletions({
      messages: conversation,
      tools: AI_TOOL_SPECS,
      toolChoice: 'auto',
      timeoutMs: Math.min(AGENT_REQUEST_TIMEOUT_MS, remaining),
    });
    return { response };
  } catch (err) {
    if (!usedTools && round === 0 && isToolsUnsupported(err)) {
      return { legacyFallback: true };
    }
    if (usedTools) {
      // 工具已经执行过，尽量保留提案；模型总结失败不应让整轮结果丢失。
      const fallback = await requestFinalAnswer(conversation, deadline);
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

async function executeToolCalls({ calls, conversation, ctx, budget, steps, run }) {
  for (const call of calls) {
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

    const started = Date.now();
    let result;
    try {
      result = await executeAiTool(call.name, call.arguments, ctx);
    } catch (err) {
      result = { ok: false, error_code: 'tool_failed', error: err.message };
    }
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
      durationMs: Date.now() - started,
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

async function runAgentLoop({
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
}) {
  const run = {
    usage: null,
    model: '',
    finalText: '',
    usedTools: false,
    roundsUsed: 0,
    stopReason: '',
  };

  for (let round = 0; round < budget.maxRounds; round += 1) {
    run.roundsUsed = round + 1;
    const outcome = await requestAgentResponse({
      conversation,
      deadline,
      round,
      usedTools: run.usedTools,
    });
    if (outcome.legacyFallback) {
      const legacyResult = await runLegacyAiChat({
        cleanMessages,
        resource,
        content,
        desiredKind,
        steps,
        task: taskKey,
        budget,
      });
      return { legacyResult };
    }
    if (outcome.stopReason) {
      run.stopReason = outcome.stopReason;
      run.finalText = outcome.finalText || '';
      break;
    }

    const applied = applyAgentResponse({
      response: outcome.response,
      conversation,
      run,
    });
    if (applied.done) break;
    await executeToolCalls({ calls: applied.calls, conversation, ctx, budget, steps, run });
  }

  return finishAgentRun(run, conversation, deadline);
}

async function finishAgentRun(run, conversation, deadline) {
  if (!run.stopReason) run.stopReason = 'rounds';
  if (run.stopReason === 'completed') run.roundsUsed = run.roundsUsed || 1;
  if (!run.finalText) run.finalText = await requestFinalAnswer(conversation, deadline);
  return run;
}

export async function runAiChat({ messages, resource, content, desiredKind, task }) {
  const cleanMessages = sanitizeMessages(messages);
  if (!cleanMessages.length) {
    throw new HttpError(400, '消息不能为空');
  }

  const taskKey = normalizeAiTask(task);
  const budget = getAiTaskBudget(taskKey);
  const startedAt = Date.now();
  const ctx = createAiToolContext({ resource, content });
  const system = buildSystemPrompt({ resource, content, desiredKind, agent: true, task: taskKey });
  const conversation = [{ role: 'system', content: system }, ...cleanMessages];
  const deadline = startedAt + budget.budgetMs;
  const steps = [];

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
  });
  if (run.legacyResult) return run.legacyResult;

  appendBudgetLimitStep(steps, budget, run.stopReason);

  const budgetInfo = makeBudgetInfo(budget, {
    rounds: run.roundsUsed,
    toolCalls: ctx.toolCalls,
    elapsedMs: Date.now() - startedAt,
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
  });
}
