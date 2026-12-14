import { buildSystemPrompt } from './prompt.js';
import { extractJson, makeBudgetInfo, toLegacyResult } from './result.js';

/** legacy 单次调用的 chat client 端口（运行期由 createChatClient 提供）。 */
type LegacyClientPort = {
  callChatCompletions: (request: {
    messages: unknown[];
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
};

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
}: LegacyChatInput) {
  // 边界：注入的 client 是既有 { callChatCompletions } 形状，只按 typeof 校验可调用。
  const view = client as { callChatCompletions?: unknown } | null | undefined;
  if (!view || typeof view.callChatCompletions !== 'function') {
    throw new Error('runLegacyAiChat 需要注入 chat client');
  }
  const startedAt = clock();
  const system = buildSystemPrompt({ resource, content, desiredKind, agent: false, task });
  // 边界：chat client 由 chat.js 构造（validateChatClient 已按 typeof 校验过可调用）。
  const chatClient = client as LegacyClientPort;
  const {
    content: raw,
    usage,
    model,
  } = await chatClient.callChatCompletions({
    messages: [{ role: 'system', content: system }, ...cleanMessages],
    signal,
  });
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
