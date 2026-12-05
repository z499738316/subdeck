/*
 * AI 助手旧 HTTP 门面（3.0-B5a）：绑定旧设置/旧工具数据/旧设置读取；
 * 3.0 使用 b5a/ai-chat service 注入 fetch/settings/工具 data/signal/clock。
 */
import { readAiConfig } from '../../settings.js';
import { getSetting } from '../../db.js';
import { createLegacyToolData } from '../ai-tools/legacy-data.js';
import { createChatClient } from './chat-client.js';
import { runAiChat as runAiChatCore } from './chat.js';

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
export { buildSystemPrompt } from './prompt.js';

export const callChatCompletions = createChatClient({
  readAiConfig,
  fetchImpl: (url, options) => globalThis.fetch(url, options),
});

const legacyToolData = createLegacyToolData();

export function runAiChat(options = {}) {
  return runAiChatCore({
    ...options,
    client: options.client || { callChatCompletions },
    data: options.data || legacyToolData,
    getSetting: options.getSetting || getSetting,
    clock: options.clock || Date.now,
    signal: options.signal || null,
  });
}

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
