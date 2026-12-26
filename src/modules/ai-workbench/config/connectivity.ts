/*
 * AI 连通测试服务（批次 5 自旧助手设置侧迁入工作台配置侧并更名）：
 * 复用 upstream-client 的请求/超时/3xx 规则，只使用 3.0 设置；
 * 错误统一为固定安全码，不把 Key/URL/上游原文带出。
 * 本文件不 import 设置存储与旧对话模块。
 */
import { HttpError } from '../../../infra/errors.js';
import { createUpstreamClient } from '../runtime/upstream-client.js';

const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g; // eslint-disable-line no-control-regex -- 有意剥离 C0/DEL
const MAX_MODEL_LENGTH = 120;
const MAX_RESPONSE_BYTES = 1024 * 1024;

/** 设置服务端口：readAiConfig 返回既有 AI 设置对象（apiKey/model/baseUrl）。 */
type TestSettingsService = {
  readAiConfig: () => unknown;
};

/** 连接测试服务入参。 */
type ConnectivityServiceOptions = {
  settingsService: TestSettingsService;
  timeoutMs?: number;
};

function safeModel(value: unknown, fallback: unknown) {
  const text = String(value || fallback || '')
    .replace(CONTROL_PATTERN, ' ')
    .trim()
    .slice(0, MAX_MODEL_LENGTH);
  return text;
}

export function createConnectivityTestService({
  settingsService,
  timeoutMs = 30000,
}: ConnectivityServiceOptions) {
  const callChatCompletions = createUpstreamClient({
    readAiConfig: settingsService.readAiConfig,
    maxResponseBytes: MAX_RESPONSE_BYTES,
  });

  async function testConnection() {
    // 边界：readAiConfig 返回既有 AI 设置对象；只读取 apiKey/model。
    const config = settingsService.readAiConfig() as { apiKey?: unknown; model?: unknown };
    if (!config.apiKey || !config.model) {
      throw new HttpError(400, 'AI 功能尚未配置', { code: 'ai_not_configured' });
    }
    const started = Date.now();
    let response: Awaited<ReturnType<typeof callChatCompletions>>;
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
