/*
 * B5a AI 助手 3.0 服务：注入 3.0 settings/fetch/clock/signal 与工具数据。
 * 一次性 JSON 响应；不写 ai_usage_counters；成功审计由路由层写。
 */
import { HttpError } from '../../../infra/errors.js';
import { createChatClient, runAiChat, AGENT_REQUEST_TIMEOUT_MS } from '../../ai-assistant/core.js';
import { outboundFetch } from '../../../infra/outbound-http.js';
import { createB5aToolData } from './tool-data.js';
import type { SettingReader, SubscriptionsSource, ToolDataRuntime } from './tool-data.js';
import type { PlatformDatabase } from '../../../types/db.js';

const MAX_ASSISTANT_RESPONSE_BYTES = 8 * 1024 * 1024;

interface AiChatSettingsService {
  readAiConfig?: (...args: unknown[]) => unknown;
}

interface AiChatServiceOptions {
  db?: PlatformDatabase;
  runtime?: ToolDataRuntime;
  settingsService?: AiChatSettingsService | null;
  fetchImpl?: typeof outboundFetch;
  clock?: () => number;
  getSetting?: SettingReader | null;
  subscriptions?: SubscriptionsSource;
}

interface AiChatRunInput {
  messages?: unknown;
  resource?: unknown;
  content?: unknown;
  desiredKind?: unknown;
  task?: unknown;
  signal?: unknown;
}

/** HttpError.extra 的局部视图：只在 instanceof 守卫后读取既有校验明细。 */
interface HttpErrorExtra {
  errors?: unknown[];
}

/** 助手错误入参的宽松视图：字段由既有映射分支读取，不做额外校验。 */
interface AiChatErrorInput {
  code?: unknown;
  name?: unknown;
  message?: string;
  status?: number;
}

/** ai-assistant JS 模块（checkJs:false）的 runAiChat 入参 seam：JSDoc 不参与推断，按运行期既有参数形态声明。 */
interface RunAiChatOptions {
  messages?: unknown;
  resource?: unknown;
  content?: unknown;
  desiredKind?: unknown;
  task?: unknown;
  client: unknown;
  data?: unknown;
  io?: unknown;
  signal?: unknown;
  clock?: () => number;
  getSetting?: unknown;
}

type RunAiChatSeam = (options: RunAiChatOptions) => Promise<unknown>;

const runAiChatSeam = runAiChat as RunAiChatSeam;

export function createB5aAiChatService({
  db,
  runtime,
  settingsService,
  fetchImpl = outboundFetch,
  clock = Date.now,
  getSetting = null,
  subscriptions = null,
}: AiChatServiceOptions = {}) {
  if (!runtime) throw new Error('B5a AI 助手需要网关 runtime');
  if (!settingsService || typeof settingsService.readAiConfig !== 'function') {
    throw new Error('B5a AI 助手需要 settingsService.readAiConfig');
  }
  const toolData = createB5aToolData({ db, runtime, getSetting, subscriptions });
  const client = {
    callChatCompletions: createChatClient({
      readAiConfig: settingsService.readAiConfig,
      maxResponseBytes: MAX_ASSISTANT_RESPONSE_BYTES,
      fetchImpl,
    }),
  };

  return {
    toolData,
    run({ messages, resource, content, desiredKind, task, signal }: AiChatRunInput) {
      return runAiChatSeam({
        messages,
        resource,
        content,
        desiredKind,
        task,
        client,
        data: toolData,
        // 26 个工具与 chat client 共用注入 fetch 与客户端断开 signal，不走全局 fetch。
        io: { fetch: fetchImpl, signal },
        signal,
        clock,
        getSetting,
      });
    },
  };
}

/** 对外固定错误映射：不带上游正文/URL/Key。 */
export function mapAiChatError(err: AiChatErrorInput) {
  if (err?.code === 'CLIENT_ABORTED') return err;
  if (err instanceof HttpError) {
    const message = String(err.message || '');
    if (err.status === 400) {
      if (/尚未配置 AI (API Key|模型)/.test(message)) {
        return new HttpError(400, 'AI 助手尚未配置', { code: 'ai_not_configured' });
      }
      const extraErrors = (err.extra as HttpErrorExtra | null)?.errors;
      return new HttpError(422, '请求参数校验未通过', {
        code: 'validation_failed',
        fieldErrors: extraErrors
          ? extraErrors.slice(0, 20).map((item) => ({
              path: 'body.messages',
              message: String(item).slice(0, 200),
            }))
          : [{ path: 'body', message: message.slice(0, 200) || '请求参数校验未通过' }],
      });
    }
    if (err.status === 404) {
      return new HttpError(404, '资源不存在', { code: 'not_found' });
    }
    if (err.status === 504) {
      return new HttpError(504, '上游服务超时', { code: 'timeout' });
    }
    if (err.status === 429) {
      return new HttpError(429, '请求过于频繁', { code: 'rate_limited' });
    }
    if (err.status >= 500) {
      return new HttpError(502, '上游服务错误', { code: 'upstream_error' });
    }
    return new HttpError(err.status, '请求失败', { code: 'validation_failed' });
  }
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
    return new HttpError(504, '上游服务超时', { code: 'timeout' });
  }
  return new HttpError(500, '服务器内部错误', { code: 'internal_error' });
}

export { AGENT_REQUEST_TIMEOUT_MS };
