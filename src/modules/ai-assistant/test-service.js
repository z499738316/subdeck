/*
 * 3.0 AI 连接测试服务（B3a）：复用 chat-client 的请求/超时/3xx 规则，
 * 只使用 3.0 设置；错误统一为固定安全码，不把 Key/URL/上游原文带出。
 * 本文件不 import 旧 db/settings/handler。
 */
import { HttpError } from '../../infra/errors.js';
import { createChatClient } from './chat-client.js';

const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g; // eslint-disable-line no-control-regex -- 有意剥离 C0/DEL
const MAX_MODEL_LENGTH = 120;
const MAX_RESPONSE_BYTES = 1024 * 1024;

function safeModel(value, fallback) {
  const text = String(value || fallback || '')
    .replace(CONTROL_PATTERN, ' ')
    .trim()
    .slice(0, MAX_MODEL_LENGTH);
  return text;
}

export function createAiTestService({ settingsService, timeoutMs = 30000 }) {
  const callChatCompletions = createChatClient({
    readAiConfig: settingsService.readAiConfig,
    maxResponseBytes: MAX_RESPONSE_BYTES,
  });

  async function testConnection() {
    const config = settingsService.readAiConfig();
    if (!config.apiKey || !config.model) {
      throw new HttpError(400, 'AI 功能尚未配置', { code: 'ai_not_configured' });
    }
    const started = Date.now();
    let response;
    try {
      response = await callChatCompletions({
        messages: [
          {
            role: 'system',
            content: 'You are a health check. Reply with the single word: ok',
          },
          { role: 'user', content: 'ping' },
        ],
        timeoutMs,
        maxTokens: 512,
      });
    } catch (error) {
      if (error instanceof HttpError && error.status === 504) {
        throw new HttpError(504, '上游服务超时', { code: 'timeout' });
      }
      // 上游状态、URL、响应原文与 Key 都不得进入错误体。
      throw new HttpError(502, '上游服务错误', { code: 'upstream_error' });
    }
    return {
      ok: true,
      model: safeModel(response?.model, config.model),
      latencyMs: Math.max(0, Date.now() - started),
    };
  }

  return { testConnection };
}
