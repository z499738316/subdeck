/*
 * AI 上游调用旧门面（B3a 参数化后）：请求/错误映射由 chat-client.js 唯一实现；
 * 旧 HTTP 继续使用旧设置与无响应体上限的默认客户端，导出面不变。
 */
import { readAiConfig } from '../../settings.js';
import { createChatClient, addUsage, isToolsUnsupported } from './chat-client.js';

export { AGENT_REQUEST_TIMEOUT_MS } from './chat-client.js';
export { addUsage, isToolsUnsupported };

export const callChatCompletions = createChatClient({
  readAiConfig,
  fetchImpl: (url, options) => globalThis.fetch(url, options),
});
