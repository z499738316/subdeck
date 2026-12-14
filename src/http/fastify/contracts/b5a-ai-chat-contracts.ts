/* B5a AI 助手契约（纯常量）：POST /api/v1/ai/chat 一次性 JSON。 */
import { QUOTA_ERROR_CODE_LIST } from '../../../modules/b5a/gateway/quota.js';
import { arr, bool, int, nullable, num, obj, str } from './b3c-view-common.js';

type Schema = Record<string, unknown>;

const looseObj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  additionalProperties: true,
  ...(required.length ? { required } : {}),
  properties,
});

const MESSAGE = looseObj(
  {
    role: str({ enum: ['user', 'assistant', 'system'] }),
    content: str(),
  },
  ['role', 'content'],
);

const STEP = looseObj(
  {
    name: str(),
    label: str(),
    detail: str(),
    ok: bool(),
    summary: str(),
    durationMs: num({ minimum: 0 }),
    truncated: bool(),
    errorCode: str(),
  },
  ['name', 'label', 'detail', 'ok', 'summary', 'durationMs', 'truncated', 'errorCode'],
);

const ACTION = looseObj({});

const BUDGET = looseObj(
  {
    task: str({ enum: ['chat', 'diagnose', 'generate_source'] }),
    label: str(),
    maxRounds: int({ minimum: 1 }),
    maxToolCalls: int({ minimum: 1 }),
    budgetMs: int({ minimum: 1 }),
    declaredBudgetMs: int({ minimum: 1 }),
    toolResultChars: int({ minimum: 1 }),
    capped: bool(),
    longTaskConfirmed: bool(),
    rounds: int({ minimum: 0 }),
    toolCalls: int({ minimum: 0 }),
    elapsedMs: int({ minimum: 0 }),
    stopReason: str(),
  },
  [
    'task',
    'label',
    'maxRounds',
    'maxToolCalls',
    'budgetMs',
    'declaredBudgetMs',
    'toolResultChars',
    'capped',
    'longTaskConfirmed',
    'rounds',
    'toolCalls',
    'elapsedMs',
    'stopReason',
  ],
);

export const AI_CHAT_REQUEST = obj(
  {
    messages: arr(MESSAGE, { minItems: 1, maxItems: 200 }),
    resourceId: int({ minimum: 1 }),
    currentContent: str(),
    desiredKind: str(),
    task: str({ enum: ['chat', 'diagnose', 'generate_source'] }),
  },
  ['messages'],
);

export const AI_CHAT_RESPONSE = obj(
  {
    reply: str(),
    proposal: nullable(looseObj({ summary: str(), content: str() }, ['summary', 'content'])),
    newResource: nullable(looseObj({})),
    actions: arr(ACTION),
    steps: arr(STEP),
    model: str(),
    usage: nullable(looseObj({})),
    budget: BUDGET,
  },
  ['reply', 'proposal', 'newResource', 'actions', 'steps', 'model', 'usage'],
);

export const SCHEMAS = Object.freeze({
  AiChatRequest: AI_CHAT_REQUEST,
  AiChatResponse: AI_CHAT_RESPONSE,
  // 公开 AI 网关配额 429 的稳定错误字段；完整响应仍按 OpenAI/Anthropic 错误信封。
  // 公开 /ai 端点不在 /api/v1 管理面路径内，此 schema 只登记错误码与 retryAfter 口径。
  AiGatewayQuotaError: {
    ...obj(
      {
        code: str({ enum: [...QUOTA_ERROR_CODE_LIST] }),
        retryAfter: int({ minimum: 1, maximum: 60 }),
      },
      ['code', 'retryAfter'],
    ),
    description:
      '公开 AI 网关配额超限（HTTP 429）错误的稳定字段：code 为三个配额码之一，retryAfter 为 1–60 秒；完整信封按 OpenAI/Anthropic 协议。',
  },
});

export const ROUTES = Object.freeze([
  {
    method: 'POST',
    path: '/api/v1/ai/chat',
    operationId: 'aiChat',
    summary: 'AI 助手对话（一次性 JSON）',
    query: 'EmptyQuery',
    body: 'AiChatRequest',
    success: { status: 200, schema: 'AiChatResponse' },
    errors: [400, 401, 403, 404, 422, 429, 500, 502, 504],
  },
]);
