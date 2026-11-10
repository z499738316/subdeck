import { buildSystemPrompt } from './prompt.js';
import { callChatCompletions } from './upstream.js';
import { extractJson, makeBudgetInfo, toLegacyResult } from './result.js';

export async function runLegacyAiChat({
  cleanMessages,
  resource,
  content,
  desiredKind,
  steps = [],
  task = 'chat',
  budget,
}) {
  const startedAt = Date.now();
  const system = buildSystemPrompt({ resource, content, desiredKind, agent: false, task });
  const {
    content: raw,
    usage,
    model,
  } = await callChatCompletions({
    messages: [{ role: 'system', content: system }, ...cleanMessages],
  });
  const result = toLegacyResult(extractJson(raw), raw, { resource, usage, model, steps });
  if (budget) {
    result.budget = makeBudgetInfo(budget, {
      rounds: 1,
      toolCalls: 0,
      elapsedMs: Date.now() - startedAt,
      stopReason: 'legacy_fallback',
    });
  }
  return result;
}
