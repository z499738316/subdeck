import { buildSystemPrompt } from './prompt.js';
import { extractJson, makeBudgetInfo, toLegacyResult } from './result.js';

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
}) {
  if (!client || typeof client.callChatCompletions !== 'function') {
    throw new Error('runLegacyAiChat 需要注入 chat client');
  }
  const startedAt = clock();
  const system = buildSystemPrompt({ resource, content, desiredKind, agent: false, task });
  const {
    content: raw,
    usage,
    model,
  } = await client.callChatCompletions({
    messages: [{ role: 'system', content: system }, ...cleanMessages],
    signal,
  });
  const result = toLegacyResult(extractJson(raw), raw, { resource, usage, model, steps, data });
  if (budget) {
    result.budget = makeBudgetInfo(budget, {
      rounds: 1,
      toolCalls: 0,
      elapsedMs: clock() - startedAt,
      stopReason: 'legacy_fallback',
    });
  }
  return result;
}
