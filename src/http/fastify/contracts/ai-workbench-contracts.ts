/*
 * AI 工作台契约（Phase 1 批次 1 能力表 + 批次 2 会话/运行/事件流）。
 * 本前缀所有操作只对管理员登录会话开放（PAT 一律 403，policy.ts COOKIE_ONLY 登记），
 * 且全部 config.ai: false——工作台不需要调用自身（敏感首段 ai-workbench）。
 * 响应视图字段与 src/modules/ai-workbench/runtime/views.ts 的显式投影一致（封闭对象）；
 * 纯常量，不 import Fastify/db/service/环境。
 */

import { AI_WORKBENCH_REASONS } from './ai-workbench-proposals-contracts.js';

type Schema = Record<string, unknown>;

const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});
/** 解析后的 JSON 投影字段（summary/budgetUsage/diagnosis/meta）：对象或 null，键不封闭。 */
const OPEN_VALUE: Schema = { type: ['object', 'null'], additionalProperties: true };
const NULLABLE_INT: Schema = { type: ['integer', 'null'] };
const NULLABLE_STR: Schema = { type: ['string', 'null'] };
const RUN_STATUS_ENUM = ['running', 'completed', 'failed', 'aborted', 'budget_exceeded'];
const LIMIT = int({ minimum: 1, maximum: 100 });
const CURSOR = int({ minimum: 0 });
const dataResponse = (schema: Schema): Schema => obj({ data: schema }, ['data']);
const listResponse = (view: string): Schema =>
  obj({ data: { type: 'array', items: ref(view) }, nextCursor: NULLABLE_INT }, [
    'data',
    'nextCursor',
  ]);

export const AI_WORKBENCH_ID_PARAMS = obj({ id: str({ pattern: '^[1-9][0-9]{0,11}$' }) }, ['id']);

/** 能力条目（管理只读投影，显式字段集合；批次 4 起含覆盖列，仍不含 schema_hash）。
 * descriptionOverride=null = 未覆盖（模型描述取 description）；roleVisibility=[] = 无角色可达。 */
export const AI_WORKBENCH_CAPABILITY_ITEM = obj(
  {
    toolName: str(),
    operationId: str(),
    method: str(),
    path: str(),
    description: str(),
    descriptionOverride: { type: ['string', 'null'] },
    risk: { type: 'string', enum: ['read', 'write', 'delete'] },
    elevated: { type: 'boolean' },
    enabled: { type: 'boolean' },
    stale: { type: 'boolean' },
    source: { type: 'string', enum: ['route', 'tool'] },
    roleVisibility: { type: 'array', items: str({ minLength: 1, maxLength: 64 }) },
    updatedAt: int(),
  },
  [
    'toolName',
    'operationId',
    'method',
    'path',
    'description',
    'descriptionOverride',
    'risk',
    'elevated',
    'enabled',
    'stale',
    'source',
    'roleVisibility',
    'updatedAt',
  ],
);

export const AI_WORKBENCH_CAPABILITY_LIST_RESPONSE = obj(
  { data: { type: 'array', items: AI_WORKBENCH_CAPABILITY_ITEM } },
  ['data'],
);

const CONVERSATION_VIEW = {
  id: int(),
  title: str(),
  status: str(),
  createdAt: int(),
  updatedAt: int(),
  lastMessageAt: int(),
};

/** 会话视图（views.ts ConversationView）。 */
export const AI_WORKBENCH_CONVERSATION_VIEW = obj(
  CONVERSATION_VIEW,
  Object.keys(CONVERSATION_VIEW),
);

const MESSAGE_VIEW = {
  id: int(),
  runId: NULLABLE_INT,
  role: str(),
  content: str(),
  meta: OPEN_VALUE,
  interrupted: { type: 'boolean' },
  createdAt: int(),
};

/** 消息视图（views.ts MessageView）；meta 为落库 JSON 的解析值。 */
export const AI_WORKBENCH_MESSAGE_VIEW = obj(MESSAGE_VIEW, Object.keys(MESSAGE_VIEW));

const RUN_VIEW = {
  id: int(),
  conversationId: NULLABLE_INT,
  source: str(),
  /** 触发器编号（触发器来源运行非空；触发器被删后置空——迁移 019 SET NULL）。 */
  triggerId: NULLABLE_INT,
  /** 触发器类型冗余列（追溯保留；触发器被删后仍在）。 */
  triggerType: NULLABLE_STR,
  /** 投递汇总（按运行聚合投递记录；无记录 null——明细端点留 P1）。 */
  delivery: {
    type: ['object', 'null'],
    additionalProperties: false,
    required: ['total', 'failed', 'skipped'],
    properties: { total: int(), failed: int(), skipped: int() },
  },
  agent: obj(
    { id: NULLABLE_INT, name: str(), reason: { type: 'string', enum: ['auto', 'specified'] } },
    ['id', 'name', 'reason'],
  ),
  status: { type: 'string', enum: RUN_STATUS_ENUM },
  statusLabel: str(),
  title: str(),
  model: str(),
  error: { type: ['string', 'null'] },
  interrupted: { type: 'boolean' },
  summary: OPEN_VALUE,
  budgetUsage: OPEN_VALUE,
  usage: obj(
    {
      model: str(),
      inputTokens: int(),
      outputTokens: int(),
      cost: { type: 'number' },
      rounds: int(),
      toolCalls: int(),
    },
    ['model', 'inputTokens', 'outputTokens', 'cost', 'rounds', 'toolCalls'],
  ),
  eventCursor: int(),
  startedBy: str(),
  startedAt: NULLABLE_INT,
  finishedAt: NULLABLE_INT,
  createdAt: int(),
};

/** 运行视图（views.ts RunView）。 */
export const AI_WORKBENCH_RUN_VIEW = obj(RUN_VIEW, Object.keys(RUN_VIEW));

/** 运行详情 = 运行视图 + 用户输入原文与诊断结论（views.ts RunDetail）。 */
export const AI_WORKBENCH_RUN_DETAIL = obj({ ...RUN_VIEW, input: str(), diagnosis: OPEN_VALUE }, [
  ...Object.keys(RUN_VIEW),
  'input',
  'diagnosis',
]);

const TOOL_CALL_VIEW = {
  seq: int(),
  at: int(),
  call: int(),
  tool: str(),
  ok: { type: 'boolean' },
  failure: { type: ['string', 'null'] },
  hint: { type: ['string', 'null'] },
  summary: OPEN_VALUE,
  durationMs: int(),
  source: str(),
};

/** 工具调用视图（service.ts ToolCallView）；summary 为白名单投影对象或 null。 */
export const AI_WORKBENCH_TOOL_CALL_VIEW = obj(TOOL_CALL_VIEW, Object.keys(TOOL_CALL_VIEW));

export const AI_WORKBENCH_CONVERSATION_RESPONSE = dataResponse(ref('AiWorkbenchConversationView'));
export const AI_WORKBENCH_CONVERSATION_LIST_RESPONSE = listResponse('AiWorkbenchConversationView');
export const AI_WORKBENCH_CONVERSATION_DETAIL_RESPONSE = dataResponse(
  obj(
    {
      conversation: ref('AiWorkbenchConversationView'),
      messages: { type: 'array', items: ref('AiWorkbenchMessageView') },
    },
    ['conversation', 'messages'],
  ),
);
export const AI_WORKBENCH_RUN_RESPONSE = dataResponse(ref('AiWorkbenchRunView'));
export const AI_WORKBENCH_RUN_LIST_RESPONSE = listResponse('AiWorkbenchRunView');
export const AI_WORKBENCH_RUN_DETAIL_RESPONSE = dataResponse(ref('AiWorkbenchRunDetail'));
export const AI_WORKBENCH_TOOL_CALL_LIST_RESPONSE = listResponse('AiWorkbenchToolCallView');
export const AI_WORKBENCH_RUN_STOP_RESPONSE = dataResponse(
  obj({ status: { const: 'stopped' } }, ['status']),
);

/** 引用对象只传类型与 id（契约草案 §9-1）；类型/长度有界，不收 URL。 */
export const AI_WORKBENCH_MESSAGE_CREATE_REQUEST = obj(
  {
    content: str({ minLength: 1, maxLength: 64000 }),
    agent: str({ minLength: 1, maxLength: 64 }),
    references: {
      type: 'array',
      maxItems: 5,
      items: obj(
        { type: str({ minLength: 1, maxLength: 32 }), id: str({ minLength: 1, maxLength: 64 }) },
        ['type', 'id'],
      ),
    },
  },
  ['content'],
);

export const AI_WORKBENCH_CONVERSATION_CREATE_REQUEST = obj({
  title: str({ minLength: 1, maxLength: 200 }),
});
export const AI_WORKBENCH_CONVERSATION_LIST_QUERY = obj({
  limit: LIMIT,
  cursor: CURSOR,
  /** 关键词搜索（Phase 4 批 5）：去首尾空白后 1–100 字符；服务层固定文案校验。 */
  q: str(),
});
export const AI_WORKBENCH_RUN_LIST_QUERY = obj({
  conversationId: int({ minimum: 1 }),
  status: { type: 'string', enum: RUN_STATUS_ENUM },
  /** 按触发器编号筛选（批次 3；可选，不传行为不变）。 */
  triggerId: int({ minimum: 1 }),
  limit: LIMIT,
  cursor: CURSOR,
});
export const AI_WORKBENCH_RUN_EVENTS_QUERY = obj({ after: int({ minimum: 0 }) });
export const AI_WORKBENCH_TOOL_CALL_LIST_QUERY = obj({ cursor: CURSOR, limit: LIMIT });

/** config.aiReason 唯一来源：路由 config 与契约 registry 复用同一字符串（等价性断言要求逐字节一致）。 */

export const AI_WORKBENCH_ROUTES = Object.freeze([
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/capabilities',
    operationId: 'aiWorkbenchCapabilities',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.surface,
    summary: 'AI 能力注册表只读列表',
    query: 'EmptyQuery',
    success: { status: 200, schema: 'AiWorkbenchCapabilityListResponse' },
    errors: [401, 403, 405, 422, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/ai-workbench/conversations',
    operationId: 'aiWorkbenchConversationCreate',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.surface,
    summary: '新建工作台会话',
    query: 'EmptyQuery',
    body: 'AiWorkbenchConversationCreateRequest',
    success: { status: 201, schema: 'AiWorkbenchConversationResponse' },
    errors: [401, 403, 405, 413, 415, 422, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/conversations',
    operationId: 'aiWorkbenchConversationList',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.surface,
    summary: '工作台会话列表（游标分页）',
    query: 'AiWorkbenchConversationListQuery',
    success: { status: 200, schema: 'AiWorkbenchConversationListResponse' },
    errors: [401, 403, 405, 422, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/conversations/:id',
    operationId: 'aiWorkbenchConversationGet',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.surface,
    summary: '工作台会话详情（含消息时间线）',
    query: 'EmptyQuery',
    params: 'AiWorkbenchIdParams',
    success: { status: 200, schema: 'AiWorkbenchConversationDetailResponse' },
    errors: [401, 403, 404, 405, 422, 500],
  },
  {
    method: 'DELETE',
    path: '/api/v1/ai-workbench/conversations/:id',
    operationId: 'aiWorkbenchConversationDelete',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.surface,
    summary: '删除工作台会话（级联消息并中止在途运行）',
    query: 'EmptyQuery',
    params: 'AiWorkbenchIdParams',
    success: { status: 204, schema: null },
    errors: [401, 403, 404, 405, 422, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/conversations/:id/export',
    operationId: 'aiWorkbenchConversationExport',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.export,
    summary: '导出会话为脱敏 Markdown（服务端清洗链、1 MiB 上限、成功写审计）',
    query: 'EmptyQuery',
    params: 'AiWorkbenchIdParams',
    success: { status: 200, contentType: 'text/markdown; charset=utf-8' },
    errors: [401, 403, 404, 405, 413, 422, 429, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/ai-workbench/conversations/:id/messages',
    operationId: 'aiWorkbenchMessageCreate',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.message,
    summary: '发送消息并创建运行（202 返回运行视图）',
    query: 'EmptyQuery',
    params: 'AiWorkbenchIdParams',
    body: 'AiWorkbenchMessageCreateRequest',
    success: { status: 202, schema: 'AiWorkbenchRunResponse' },
    errors: [401, 403, 404, 405, 409, 413, 415, 422, 429, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/runs',
    operationId: 'aiWorkbenchRunList',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.surface,
    summary: '运行历史列表（按会话与状态过滤，游标分页）',
    query: 'AiWorkbenchRunListQuery',
    success: { status: 200, schema: 'AiWorkbenchRunListResponse' },
    errors: [401, 403, 405, 422, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/runs/:id',
    operationId: 'aiWorkbenchRunGet',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.surface,
    summary: '运行详情（含输入原文、诊断结论与预算用量）',
    query: 'EmptyQuery',
    params: 'AiWorkbenchIdParams',
    success: { status: 200, schema: 'AiWorkbenchRunDetailResponse' },
    errors: [401, 403, 404, 405, 422, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/runs/:id/events',
    operationId: 'aiWorkbenchRunEvents',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.surface,
    summary: '运行事件流（SSE，Last-Event-ID 或 after 断线续传）',
    query: 'AiWorkbenchRunEventsQuery',
    params: 'AiWorkbenchIdParams',
    success: { status: 200, contentType: 'text/event-stream' },
    errors: [401, 403, 404, 405, 409, 422, 429, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/runs/:id/tool-calls',
    operationId: 'aiWorkbenchToolCallList',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.surface,
    summary: '工具调用分批读取（游标分页）',
    query: 'AiWorkbenchToolCallListQuery',
    params: 'AiWorkbenchIdParams',
    success: { status: 200, schema: 'AiWorkbenchToolCallListResponse' },
    errors: [401, 403, 404, 405, 422, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/ai-workbench/runs/:id/stop',
    operationId: 'aiWorkbenchRunStop',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.stop,
    summary: '中止运行（立即返回，不等待在途调用）',
    query: 'EmptyQuery',
    params: 'AiWorkbenchIdParams',
    body: 'EmptyBody',
    success: { status: 200, schema: 'AiWorkbenchRunStopResponse' },
    errors: [401, 403, 404, 405, 409, 413, 415, 422, 429, 500],
  },
]);

export const AI_WORKBENCH_SCHEMAS = {
  AiWorkbenchIdParams: AI_WORKBENCH_ID_PARAMS,
  AiWorkbenchConversationView: AI_WORKBENCH_CONVERSATION_VIEW,
  AiWorkbenchMessageView: AI_WORKBENCH_MESSAGE_VIEW,
  AiWorkbenchRunView: AI_WORKBENCH_RUN_VIEW,
  AiWorkbenchRunDetail: AI_WORKBENCH_RUN_DETAIL,
  AiWorkbenchToolCallView: AI_WORKBENCH_TOOL_CALL_VIEW,
  AiWorkbenchConversationResponse: AI_WORKBENCH_CONVERSATION_RESPONSE,
  AiWorkbenchConversationListResponse: AI_WORKBENCH_CONVERSATION_LIST_RESPONSE,
  AiWorkbenchConversationDetailResponse: AI_WORKBENCH_CONVERSATION_DETAIL_RESPONSE,
  AiWorkbenchRunResponse: AI_WORKBENCH_RUN_RESPONSE,
  AiWorkbenchRunListResponse: AI_WORKBENCH_RUN_LIST_RESPONSE,
  AiWorkbenchRunDetailResponse: AI_WORKBENCH_RUN_DETAIL_RESPONSE,
  AiWorkbenchToolCallListResponse: AI_WORKBENCH_TOOL_CALL_LIST_RESPONSE,
  AiWorkbenchRunStopResponse: AI_WORKBENCH_RUN_STOP_RESPONSE,
  AiWorkbenchConversationCreateRequest: AI_WORKBENCH_CONVERSATION_CREATE_REQUEST,
  AiWorkbenchMessageCreateRequest: AI_WORKBENCH_MESSAGE_CREATE_REQUEST,
  AiWorkbenchConversationListQuery: AI_WORKBENCH_CONVERSATION_LIST_QUERY,
  AiWorkbenchRunListQuery: AI_WORKBENCH_RUN_LIST_QUERY,
  AiWorkbenchRunEventsQuery: AI_WORKBENCH_RUN_EVENTS_QUERY,
  AiWorkbenchToolCallListQuery: AI_WORKBENCH_TOOL_CALL_LIST_QUERY,
};
