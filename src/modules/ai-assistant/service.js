import { callChatCompletions } from './upstream.js';

export {
  AI_TASK_BUDGETS,
  AI_TASK_KEYS,
  AI_TASK_LABELS,
  AI_PROXY_TIMEOUT_CONFIRMED_KEY,
  AI_SYNC_BUDGET_CAP_MS,
  getAiTaskBudget,
  isProxyTimeoutConfirmed,
  normalizeAiTask,
} from './budgets.js';
export { runAiChat } from './chat.js';
export { buildSystemPrompt } from './prompt.js';
export { callChatCompletions } from './upstream.js';

export async function testAiConnection() {
  const started = Date.now();
  const { model } = await callChatCompletions({
    messages: [
      { role: 'system', content: 'You are a health check. Reply with the single word: ok' },
      { role: 'user', content: 'ping' },
    ],
    timeoutMs: 30000,
    // 推理模型会先用输出额度思考，8 个 token 容易被推理耗尽而返回空正文。
    maxTokens: 512,
  });
  return { ok: true, model, latencyMs: Date.now() - started };
}
