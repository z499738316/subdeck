import { AGENT_REQUEST_TIMEOUT_MS } from './chat-client.js';
import { buildSystemPrompt } from './prompt.js';
import { extractJson, makeBudgetInfo, toLegacyResult } from './result.js';

/** legacy 单次调用的 chat client 端口（运行期由 createChatClient 提供）。 */
type LegacyClientPort = {
  callChatCompletions: (request: {
    messages: unknown[];
    timeoutMs?: number;
    signal?: AbortSignal | null;
  }) => Promise<{ content?: string; usage?: unknown; model?: unknown }>;
};

/** runLegacyAiChat 入参视图：client/budget/data 由 chat.js 注入。 */
type LegacyChatInput = {
  cleanMessages: unknown[];
  resource?: unknown;
  content?: unknown;
  desiredKind?: unknown;
  steps?: unknown;
  task?: unknown;
  budget?: unknown;
  client?: unknown;
  data?: unknown;
  clock?: () => number;
  signal?: AbortSignal | null;
  deadline?: number;
};

/** 与 chat.ts 请求门槛一致：剩余预算不足 5s 不再发起上游请求。 */
const MIN_LEGACY_REQUEST_MS = 5000;
const LEGACY_BUDGET_EXHAUSTED_REPLY = '任务时间预算已用尽，未能生成回复，请稍后重试。';

function clientAbortedError(cause: unknown = null) {
  if ((cause as { code?: unknown } | null | undefined)?.code === 'CLIENT_ABORTED') return cause;
  const error: Error & { code?: string } = new Error('客户端已断开');
  error.code = 'CLIENT_ABORTED';
  return error;
}

/** 计算本次 legacy 请求超时上限：剩余预算不足/非法返回 0；无 deadline 用默认单次上限。 */
function legacyRequestTimeout(deadline: unknown, clock: () => number) {
  if (deadline === undefined || deadline === null) return AGENT_REQUEST_TIMEOUT_MS;
  if (typeof deadline !== 'number') return 0;
  const remaining = deadline - clock();
  if (!Number.isFinite(remaining) || remaining < MIN_LEGACY_REQUEST_MS) return 0;
  return Math.floor(Math.min(AGENT_REQUEST_TIMEOUT_MS, remaining));
}

function legacyTimeoutResult({
  budget,
  steps,
  startedAt,
  clock,
}: {
  budget: unknown;
  steps: unknown;
  startedAt: number;
  clock: () => number;
}) {
  const result: ReturnType<typeof toLegacyResult> = {
    reply: LEGACY_BUDGET_EXHAUSTED_REPLY,
    proposal: null,
    newResource: null,
    actions: [],
    steps,
    model: undefined,
    usage: null,
  };
  if (budget) {
    result.budget = makeBudgetInfo(budget as Parameters<typeof makeBudgetInfo>[0], {
      rounds: 0,
      toolCalls: 0,
      elapsedMs: clock() - startedAt,
      stopReason: 'time',
    });
  }
  return result;
}

function isClientAborted(err: unknown, signal: AbortSignal | null) {
  return (
    Boolean(signal?.aborted) ||
    (err as { code?: unknown } | null | undefined)?.code === 'CLIENT_ABORTED'
  );
}

export async function runLegacyAiChat({
  cleanMessages,
  resource,
  content,
  desiredKind,
  steps = [],
  task = 'chat',
  budget,
  client,
  data = null,
  clock = Date.now,
  signal = null,
  deadline,
}: LegacyChatInput) {
  // 边界：注入的 client 是既有 { callChatCompletions } 形状，只按 typeof 校验可调用。
  const view = client as { callChatCompletions?: unknown } | null | undefined;
  if (!view || typeof view.callChatCompletions !== 'function') {
    throw new Error('runLegacyAiChat 需要注入 chat client');
  }
  const startedAt = clock();
  if (signal?.aborted) throw clientAbortedError();
  const timeoutMs = legacyRequestTimeout(deadline, clock);
  if (!timeoutMs) return legacyTimeoutResult({ budget, steps, startedAt, clock });
  const system = buildSystemPrompt({ resource, content, desiredKind, agent: false, task });
  // 边界：chat client 由 chat.js 构造（validateChatClient 已按 typeof 校验过可调用）。
  const chatClient = client as LegacyClientPort;
  let response: { content?: string; usage?: unknown; model?: unknown };
  try {
    response = await chatClient.callChatCompletions({
      messages: [{ role: 'system', content: system }, ...cleanMessages],
      timeoutMs,
      signal,
    });
  } catch (err) {
    if (isClientAborted(err, signal)) throw clientAbortedError(err);
    throw err;
  }
  const { content: raw, usage, model } = response;
  const result = toLegacyResult(extractJson(raw), raw as string, {
    resource,
    usage,
    model,
    steps,
    data,
  });
  if (budget) {
    result.budget = makeBudgetInfo(budget as Parameters<typeof makeBudgetInfo>[0], {
      rounds: 1,
      toolCalls: 0,
      elapsedMs: clock() - startedAt,
      stopReason: 'legacy_fallback',
    });
  }
  return result;
}
