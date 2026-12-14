/* B5a AI 助手 core 入口（3.0 注入式）：不绑定旧 settings/db/工具数据。 */
export {
  createChatClient,
  addUsage,
  isToolsUnsupported,
  AGENT_REQUEST_TIMEOUT_MS,
} from './chat-client.js';
export { runAiChat } from './chat.js';
export { runLegacyAiChat } from './legacy.js';
export { buildSystemPrompt } from './prompt.js';
export { extractJson, finalizeAgentResult, makeBudgetInfo, toLegacyResult } from './result.js';
export {
  AI_TASK_BUDGETS,
  AI_TASK_KEYS,
  AI_TASK_LABELS,
  AI_PROXY_TIMEOUT_CONFIRMED_KEY,
  AI_SYNC_BUDGET_CAP_MS,
  BUDGET_STOP_TEXT,
  getAiTaskBudget,
  isProxyTimeoutConfirmed,
  normalizeAiTask,
  toolResultLimit,
} from './budgets.js';
