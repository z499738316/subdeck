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
/** 工具调用后最终请求失败的固定安全文案：不拼接任何上游异常细节。 */
const TOOL_FINAL_FAILURE_REPLY = '工具执行完成，但最终回复生成失败，请稍后重试。';

/** 对话条目视图：system/user/assistant/tool 共用同一形状，字段由既有 loop 写入。 */
type Entry = { role?: unknown; [key: string]: unknown };

/** 归一化工具调用（chat-client 输出）。 */
type AgentToolCall = { id: string; name: string; arguments: string };

/** chat client 响应视图：只读取既有字段。 */
type AgentResponseView = {
  content: string;
  toolCalls?: AgentToolCall[];
  usage?: unknown;
  model?: unknown;
};

/** chat client 端口（createChatClient 的运行期形状）。 */
type ChatClientPort = {
  callChatCompletions: (request: {
    messages: unknown[];
    tools?: unknown;
    toolChoice?: unknown;
    timeoutMs?: number;
    signal?: AbortSignal | null;
  }) => Promise<AgentResponseView>;
};

/** 单轮对话上下文（runAiChat 组装，轮次内共享）。 */
type AgentContext = {
  client: ChatClientPort;
  data?: unknown;
  signal?: AbortSignal | null;
  clock: () => number;
};

/** 时间线步骤（键序与 base 一致）。 */
type AgentStep = {
  name: string;
  label: string;
  detail: string;
  ok: boolean;
  summary: string;
  durationMs: number;
  truncated: boolean;
  errorCode: string;
};

/** agent 循环累计状态。 */
type AgentRun = {
  usage: unknown;
  model: unknown;
  finalText: string;
  usedTools: boolean;
  roundsUsed: number;
  stopReason: string;
};

/** 循环入参（runAiChat 组装）。 */
type AgentArgs = {
  cleanMessages: Entry[];
  resource: unknown;
  content: unknown;
  desiredKind: unknown;
  taskKey: string;
  budget: ReturnType<typeof getAiTaskBudget>;
  ctx: ReturnType<typeof createAiToolContext>;
  conversation: Entry[];
  deadline: number;
  steps: AgentStep[];
  context: AgentContext;
};

/** executeToolCalls 入参（一轮内共享的循环状态）。 */
type ExecuteToolCallsInput = {
  calls: AgentToolCall[];
  conversation: Entry[];
  ctx: ReturnType<typeof createAiToolContext>;
  budget: ReturnType<typeof getAiTaskBudget>;
  steps: AgentStep[];
  run: AgentRun;
  context: AgentContext;
};

/** 单轮结果：legacy 回退、收敛或继续下一轮。 */
type RoundResult = { legacyResult?: unknown; done?: boolean };

/** 模型单次请求结果：legacy 回退、预算停止或正常响应。 */
type AgentOutcome = {
  response?: AgentResponseView;
  legacyFallback?: boolean;
  stopReason?: string;
  finalText?: string;
};

/** runAiChat 入参（b5a 路由/组合根注入）。 */
type RunAiChatInput = {
  messages?: unknown;
  resource?: unknown;
  content?: unknown;
  desiredKind?: unknown;
  task?: unknown;
  client?: unknown;
  data?: unknown;
  io?: unknown;
  signal?: AbortSignal | null;
  clock?: () => number;
  getSetting?: unknown;
};

function throwIfAborted(signal?: AbortSignal | null) {
  if (!signal?.aborted) return;
  throw clientAbortError();
}

function clientAbortError(cause: unknown = null) {
  // 异常对象边界：只按既有 code 判定是否已是断开错误。
  if ((cause as { code?: unknown } | null | undefined)?.code === 'CLIENT_ABORTED') return cause;
  const error: Error & { code?: string } = new Error('客户端已断开');
  error.code = 'CLIENT_ABORTED';
  return error;
}

/** 异常对象边界：只读取既有 code 判定客户端断开（catch 变量为 unknown）。 */
function isClientAborted(err: unknown) {
  return (err as { code?: unknown } | null | undefined)?.code === 'CLIENT_ABORTED';
}

function sanitizeMessages(messages: unknown): Entry[] {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter(
      (m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string',
    )
    .slice(-MAX_HISTORY)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_MESSAGE_CHARS) }));
}

async function requestFinalAnswer(
  conversation: Entry[],
  deadline: number,
  { client, signal, clock }: AgentContext,
) {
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
    if (isClientAborted(err) || signal?.aborted) throw clientAbortError(err);
    return '';
  }
}

async function requestAgentResponse({
  conversation,
  deadline,
  round,
  usedTools,
  context,
}: {
  conversation: Entry[];
  deadline: number;
  round: number;
  usedTools: boolean;
  context: AgentContext;
}): Promise<AgentOutcome> {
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
    if (isClientAborted(err) || signal?.aborted) throw clientAbortError(err);
    if (!usedTools && round === 0 && isToolsUnsupported(err)) {
      return { legacyFallback: true };
    }
    if (usedTools) {
      const fallback = await requestFinalAnswer(conversation, deadline, context);
      return {
        stopReason: 'error',
        finalText: fallback || TOOL_FINAL_FAILURE_REPLY,
      };
    }
    throw err;
  }
}

function toOpenAiToolCall(call: AgentToolCall) {
  return {
    id: call.id,
    type: 'function',
    function: { name: call.name, arguments: call.arguments },
  };
}

async function executeToolCalls({
  calls,
  conversation,
  ctx,
  budget,
  steps,
  run,
  context,
}: ExecuteToolCallsInput) {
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
    let result: Awaited<ReturnType<typeof executeAiTool>>;
    try {
      result = await executeAiTool(call.name, call.arguments, ctx);
    } catch (err) {
      result = {
        ok: false,
        error_code: 'tool_failed',
        // 异常对象边界：只读取既有 message 字段。
        error: (err as { message?: string } | null | undefined)?.message,
      };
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

function appendBudgetLimitStep(
  steps: AgentStep[],
  budget: ReturnType<typeof getAiTaskBudget>,
  stopReason: string,
) {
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

/** 应用模型响应：无工具调用即收敛，有工具调用则追加 assistant 消息。 */
function applyAgentResponse({
  response,
  conversation,
  run,
}: {
  response: AgentResponseView;
  conversation: Entry[];
  run: AgentRun;
}): { calls: AgentToolCall[]; done?: undefined } | { done: true; calls?: undefined } {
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
  deadline,
  context,
}: {
  cleanMessages: Entry[];
  resource: unknown;
  content: unknown;
  desiredKind: unknown;
  steps: AgentStep[];
  taskKey: string;
  budget: ReturnType<typeof getAiTaskBudget>;
  deadline: number;
  context: AgentContext;
}) {
  return runLegacyAiChat({
    cleanMessages,
    resource,
    content,
    desiredKind,
    steps,
    task: taskKey,
    budget,
    deadline,
    client: context.client,
    data: context.data,
    clock: context.clock,
    signal: context.signal,
  });
}

async function runAgentRound(args: AgentArgs, round: number, run: AgentRun): Promise<RoundResult> {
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
  // 边界：无 stopReason/legacyFallback 即表示本次响应成功（AgentOutcome 的不变量）。
  const applied = applyAgentResponse({
    response: outcome.response as AgentResponseView,
    conversation,
    run,
  });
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

async function runAgentLoop(args: AgentArgs): Promise<AgentRun | { legacyResult: unknown }> {
  const run: AgentRun = {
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

async function finishAgentRun(args: AgentArgs, run: AgentRun): Promise<AgentRun> {
  const { conversation, deadline, context } = args;
  if (!run.stopReason) run.stopReason = 'rounds';
  if (run.stopReason === 'completed') run.roundsUsed = run.roundsUsed || 1;
  if (!run.finalText) run.finalText = await requestFinalAnswer(conversation, deadline, context);
  return run;
}

function validateChatClient(client: unknown) {
  // 边界：注入的 client 是既有 { callChatCompletions } 形状，只按 typeof 校验可调用。
  const view = client as { callChatCompletions?: unknown } | null | undefined;
  if (!view || typeof view.callChatCompletions !== 'function') {
    throw new Error('runAiChat 需要注入 chat client');
  }
}

function sanitizeChatMessages(messages: unknown, signal?: AbortSignal | null) {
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
}: RunAiChatInput) {
  validateChatClient(client);
  const cleanMessages = sanitizeChatMessages(messages, signal);

  const taskKey = normalizeAiTask(task);
  const budget = getAiTaskBudget(taskKey, { getSetting });
  const startedAt = clock();
  const ctx = createAiToolContext({ resource, content, data, io });
  const system = buildSystemPrompt({ resource, content, desiredKind, agent: true, task: taskKey });
  const conversation: Entry[] = [{ role: 'system', content: system }, ...cleanMessages];
  const deadline = startedAt + budget.budgetMs;
  const steps: AgentStep[] = [];
  const context: AgentContext = { client: client as ChatClientPort, data, signal, clock };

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
  if ('legacyResult' in run) return run.legacyResult;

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
