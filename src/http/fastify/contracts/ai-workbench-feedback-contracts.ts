/*
 * 用户反馈契约（Phase 4 批 5，01 §4.6 / §4.9-a）：
 * - PUT /api/v1/ai-workbench/messages/:id/feedback：提交 / 覆盖反馈；
 * - DELETE /api/v1/ai-workbench/messages/:id/feedback：清除反馈（204 幂等）；
 * - GET /api/v1/ai-workbench/feedback：反馈列表 + 全局 summary（按消息 id 倒序分页）。
 * 全部 config.ai:false（工作台自身反馈数据，含对话正文摘录）、Cookie-only（policy.ts 逐条登记）。
 * 纯常量，不 import Fastify/db/service/环境。
 */
import { AI_WORKBENCH_REASONS } from './ai-workbench-proposals-contracts.js';

type Schema = Record<string, unknown>;
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});
const NULLABLE_INT: Schema = { type: ['integer', 'null'] };

export const FEEDBACK_RATING_ENUM = ['up', 'down'] as const;
export const FEEDBACK_REASON_ENUM = [
  'inaccurate',
  'incomplete',
  'irrelevant',
  'too_slow',
  'unsafe',
  'tool_error',
  'other',
] as const;

export const AI_WORKBENCH_FEEDBACK_ITEM = obj(
  {
    messageId: int(),
    conversationId: int(),
    conversationTitle: str(),
    runId: NULLABLE_INT,
    rating: { type: 'string', enum: [...FEEDBACK_RATING_ENUM] },
    reasons: { type: 'array', items: { type: 'string', enum: [...FEEDBACK_REASON_ENUM] } },
    note: str(),
    createdAt: int(),
    questionExcerpt: str(),
    answerExcerpt: str(),
    agent: obj({ id: NULLABLE_INT, name: str() }, ['id', 'name']),
    model: str(),
  },
  [
    'messageId',
    'conversationId',
    'conversationTitle',
    'runId',
    'rating',
    'reasons',
    'note',
    'createdAt',
    'questionExcerpt',
    'answerExcerpt',
    'agent',
    'model',
  ],
);

export const AI_WORKBENCH_FEEDBACK_SUMMARY = obj(
  {
    totals: obj({ up: int(), down: int() }, ['up', 'down']),
    byRole: {
      type: 'array',
      items: obj({ agentId: NULLABLE_INT, agentName: str(), up: int(), down: int() }, [
        'agentId',
        'agentName',
        'up',
        'down',
      ]),
    },
    byModel: {
      type: 'array',
      items: obj({ model: str(), up: int(), down: int() }, ['model', 'up', 'down']),
    },
  },
  ['totals', 'byRole', 'byModel'],
);

export const AI_WORKBENCH_FEEDBACK_RESPONSE = obj({ data: AI_WORKBENCH_FEEDBACK_ITEM }, ['data']);

export const AI_WORKBENCH_FEEDBACK_LIST_RESPONSE = obj(
  {
    data: { type: 'array', items: AI_WORKBENCH_FEEDBACK_ITEM },
    nextCursor: NULLABLE_INT,
    summary: AI_WORKBENCH_FEEDBACK_SUMMARY,
  },
  ['data', 'nextCursor', 'summary'],
);

export const AI_WORKBENCH_FEEDBACK_LIST_QUERY = obj({
  rating: { type: 'string', enum: [...FEEDBACK_RATING_ENUM] },
  agentId: int({ minimum: 1 }),
  limit: int({ minimum: 1, maximum: 100 }),
  cursor: int({ minimum: 0 }),
});

export const AI_WORKBENCH_MESSAGE_FEEDBACK_SET_REQUEST = obj(
  {
    rating: { type: 'string', enum: [...FEEDBACK_RATING_ENUM] },
    reasons: {
      type: 'array',
      maxItems: 7,
      uniqueItems: true,
      items: { type: 'string', enum: [...FEEDBACK_REASON_ENUM] },
    },
    note: str(),
  },
  ['rating'],
);

export const AI_WORKBENCH_FEEDBACK_ROUTES = Object.freeze([
  {
    method: 'PUT',
    path: '/api/v1/ai-workbench/messages/:id/feedback',
    operationId: 'aiWorkbenchMessageFeedbackSet',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.feedback,
    summary: '提交或覆盖助手回答反馈（赞 / 踩 + 原因码 + 备注）',
    query: 'EmptyQuery',
    params: 'AiWorkbenchIdParams',
    body: 'AiWorkbenchMessageFeedbackSetRequest',
    success: { status: 200, schema: 'AiWorkbenchFeedbackResponse' },
    errors: [401, 403, 404, 405, 413, 415, 422, 429, 500],
  },
  {
    method: 'DELETE',
    path: '/api/v1/ai-workbench/messages/:id/feedback',
    operationId: 'aiWorkbenchMessageFeedbackClear',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.feedback,
    summary: '清除助手回答反馈（无反馈仍 204）',
    query: 'EmptyQuery',
    params: 'AiWorkbenchIdParams',
    success: { status: 204, schema: null },
    errors: [401, 403, 404, 405, 422, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/feedback',
    operationId: 'aiWorkbenchFeedbackList',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.feedback,
    summary: '反馈列表（按消息编号倒序游标分页）与全局汇总',
    query: 'AiWorkbenchFeedbackListQuery',
    success: { status: 200, schema: 'AiWorkbenchFeedbackListResponse' },
    errors: [401, 403, 405, 422, 429, 500],
  },
]);

export const AI_WORKBENCH_FEEDBACK_SCHEMAS = {
  AiWorkbenchFeedbackItem: AI_WORKBENCH_FEEDBACK_ITEM,
  AiWorkbenchFeedbackSummary: AI_WORKBENCH_FEEDBACK_SUMMARY,
  AiWorkbenchFeedbackResponse: AI_WORKBENCH_FEEDBACK_RESPONSE,
  AiWorkbenchFeedbackListResponse: AI_WORKBENCH_FEEDBACK_LIST_RESPONSE,
  AiWorkbenchFeedbackListQuery: AI_WORKBENCH_FEEDBACK_LIST_QUERY,
  AiWorkbenchMessageFeedbackSetRequest: AI_WORKBENCH_MESSAGE_FEEDBACK_SET_REQUEST,
};
