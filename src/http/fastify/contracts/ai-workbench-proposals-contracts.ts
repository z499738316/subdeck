import {
  TOOL_DESCRIPTIONS as READ_TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS as READ_TOOL_INPUT_SCHEMAS,
} from '../../../modules/ai-workbench/tools/schemas.js';

const SEARCH_KNOWLEDGE_DESCRIPTION = READ_TOOL_DESCRIPTIONS.search_knowledge;
const SEARCH_KNOWLEDGE_INPUT_SCHEMA = READ_TOOL_INPUT_SCHEMAS.search_knowledge;

type Schema = Record<string, unknown>;
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const LIMIT = int({ minimum: 1, maximum: 100 });
const CURSOR = int({ minimum: 0 });
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

/*
 * AI 工作台提案与能力覆盖契约（Phase 1 批次 3，从 ai-workbench-contracts.ts 拆出满足行数上限）：
 * 提案 5 端点 + 能力覆盖 1 端点全部 config.ai:false（可推进提案状态 / 重新启用能力）。
 */
export const AI_WORKBENCH_REASONS = {
  surface: '敏感：工作台自身管理面，不需要调用自身，内容与模型侧工具清单重叠',
  message: '敏感：可自行创建运行并产生模型调用，不暴露给模型上下文',
  stop: '敏感：可推进运行状态并中止在途运行，不暴露给模型上下文',
  proposalStatus: '敏感：可推进提案状态并触发业务写执行，不暴露给模型上下文',
  knowledge: '只读文档检索：仅返回当前版本公开文档片段，不含凭据与地址',
  trigger: '敏感：触发器正文含提示词模板与投递 / 去重 / 过滤配置，不暴露给模型上下文',
  output: '敏感：产出正文、指标配置与投递配置，不暴露给模型上下文',
  outputReadings: '敏感：页面展示用只读读数，不暴露给模型上下文，模型侧由流量与取证工具覆盖',
  proposalRead: '敏感：提案内容与快照属管理面数据，不暴露给模型上下文',
  capabilityOverride: '敏感：可重新启用或停用模型能力并改变可见性，不暴露给模型上下文',
  export: '敏感：导出会话正文（含用户输入与模型输出），不暴露给模型上下文',
  feedback: '敏感：工作台自身反馈数据，含对话正文摘录，不暴露给模型上下文',
};
/** 提案状态枚举（7 值，01 §4.1）。 */
export const AI_WORKBENCH_PROPOSAL_STATUS_ENUM = [
  'pending',
  'awaiting_approval',
  'executing',
  'completed',
  'failed',
  'rejected',
  'cancelled',
] as const;

export const AI_WORKBENCH_PROPOSAL_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  pending: '待确认',
  awaiting_approval: '待审批',
  executing: '执行中',
  completed: '执行完成',
  failed: '执行失败',
  rejected: '拒绝',
  cancelled: '取消',
});

/**
 * 提案 JSON 列（payload/diff）形状（批次 3 P1-2 裁决；批次 4 复验轮 P1-2 修复适配嵌套结构）：
 * - 顶层属性白名单：写能力参数键并集（id/body/enabled/expectedRevision/resourceId/aggregateId/
 *   accessId/agentId/versionNo 等，含预算写工具的 accessId/agentId），maxProperties=10；
 *   `id` 兼容数值与订阅字符串 ID（`sub_…`，写工具 SAFE_ID）；
 * - 值标量化只到嵌套值层：顶层附加键（`before`/`after`/`willCreate`/`willDelete`/`budget`/`fields`
 *   等）与 `body` 的值为「标量 / 嵌套值数组 / 嵌套值对象」；嵌套值层再收窄为
 *   「标量 / 标量数组 / 标量值对象」（真实 diff `{before:{enabled:true},after:{enabled:false}}`、
 *   `{willCreate:{…}}` 与 payload `body.budget`、`body.monitor_ids` 等嵌套结构；叶值仍只允许
 *   string/number/boolean/null，不允许再向下的自由嵌套）；
 * - additionalProperties 保持开放值而非 false（键集合随能力扩展），契约门禁
 *   `fastify-b3a-contract` 按 `strictObjectExceptions` 白名单豁免 payload/diff/body 的
 *   additionalProperties:false 断言——理由：内容载体字段（落库 JSON 投影），
 *   顶层字段集合受白名单与上限约束、嵌套值层标量化，深度由
 *   `test/ai-workbench-declarations.test.ts` 锁定，HTTP 序列化由
 *   `test/ai-workbench-routes.test.ts` 的真实嵌套提案用例回归；
 *   敏感性由 `sanitizeForStore` 失败关闭兜底。
 */
const PROPOSAL_SCALAR = { type: ['string', 'number', 'boolean', 'null'] };
/** 嵌套值层：标量 | 标量数组 | 标量值对象（叶值标量化，不再向下嵌套）。 */
const PROPOSAL_NESTED_VALUE = {
  anyOf: [
    PROPOSAL_SCALAR,
    { type: 'array', items: PROPOSAL_SCALAR },
    { type: 'object', additionalProperties: PROPOSAL_SCALAR },
  ],
};
/** 顶层附加键值层：标量 | 嵌套值数组 | 嵌套值对象（如 before/after/willCreate/budget/fields）。 */
const PROPOSAL_RECORD_VALUE = {
  anyOf: [
    PROPOSAL_SCALAR,
    { type: 'array', items: PROPOSAL_NESTED_VALUE },
    { type: 'object', additionalProperties: PROPOSAL_NESTED_VALUE },
  ],
};
const PROPOSAL_RECORD_JSON = {
  type: ['object', 'null'],
  properties: {
    id: { type: ['integer', 'string'] },
    // Phase 4 批 1：回滚两件入参（服务端 result.targetId 仍由域端口给出，R-05）。
    resourceId: { type: 'integer' },
    aggregateId: { type: 'integer' },
    accessId: { type: 'integer' },
    agentId: { type: 'integer' },
    versionNo: { type: 'integer' },
    /** 请求体载体：键集合随资源类型变化；值为嵌套值层（与顶层附加键同形——
     * Phase 2 批 1 触发器的 delivery / dedupe 携带标量数组值，body 值层由
     * NESTED_VALUE 扩为 RECORD_VALUE，T8-02 登记；封闭与敏感性仍由
     * 服务层校验 + sanitizeForStore 失败关闭兜底）。 */
    body: {
      type: 'object',
      maxProperties: 64,
      additionalProperties: PROPOSAL_RECORD_VALUE,
    },
    enabled: { type: 'boolean' },
    expectedRevision: { type: ['integer', 'null'] },
  },
  maxProperties: 10,
  additionalProperties: PROPOSAL_RECORD_VALUE,
};

/**
 * 测试返工 B-1：diff 三字段（before / after / willCreate / willDelete）值层与 payload.body
 * 同形（RECORD_VALUE）——触发器 update 的 `before.delivery = {channelIds:[…]}` 是
 * 「值为标量数组的对象」，NESTED_VALUE 第三分支放不下（真实 HTTP 500 根因）。
 * 顶层附加键（diff 自身的 additionalProperties）同步扩展；二级嵌套约束同款
 * （值为「标量 / 标量数组 / 标量值对象」，不放开再向下自由嵌套）；敏感性仍由
 * sanitizeForStore 失败关闭兜底，深度由 ai-workbench-declarations P1-2 锁定。
 */
const PROPOSAL_DIFF_RECORD_JSON = {
  type: ['object', 'null'],
  properties: {
    before: { type: 'object', maxProperties: 64, additionalProperties: PROPOSAL_RECORD_VALUE },
    after: { type: 'object', maxProperties: 64, additionalProperties: PROPOSAL_RECORD_VALUE },
    willCreate: { type: 'object', maxProperties: 64, additionalProperties: PROPOSAL_RECORD_VALUE },
    willDelete: { type: 'object', maxProperties: 64, additionalProperties: PROPOSAL_RECORD_VALUE },
    // 注意：Phase 1 的 `fields`（订阅类改动字段清单）是**数组**，不声明为对象载体，
    // 由顶层 additionalProperties（RECORD_VALUE，支持「嵌套值数组」）承载。
  },
  maxProperties: 8,
  additionalProperties: PROPOSAL_RECORD_VALUE,
};

/** 执行结果封闭形状：固定字段集合（脱敏标量）。 */
const PROPOSAL_EXEC_RESULT = {
  type: ['object', 'null'],
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    engineSyncPending: { type: 'boolean' },
    warnings: { type: 'array', maxItems: 20, items: str({ maxLength: 200 }) },
    durationMs: int({ minimum: 0 }),
    failureKind: { type: ['string', 'null'] },
    message: { type: ['string', 'null'], maxLength: 500 },
    observed: { type: ['string', 'null'], maxLength: 200 },
    reason: { type: ['string', 'null'], maxLength: 200 },
  },
};

const PROPOSAL_VIEW = obj(
  {
    id: int(),
    number: str(),
    runId: { type: ['integer', 'null'] },
    /** 会话归属（批次 3 进契约：可空；触发器运行产出恒 null——02-ui §7.8 定位分流）。 */
    conversationId: { type: ['integer', 'null'] },
    toolName: str(),
    kind: {
      type: 'string',
      enum: ['create', 'update', 'delete', 'toggle', 'merge', 'batch', 'config'],
    },
    targetType: str(),
    targetId: { type: ['string', 'null'] },
    title: str(),
    payload: PROPOSAL_RECORD_JSON,
    diff: PROPOSAL_DIFF_RECORD_JSON,
    summary: str(),
    origin: {
      type: 'array',
      items: obj(
        {
          tool: str({ maxLength: 64 }),
          seq: int({ minimum: 0 }),
          objectTypes: { type: 'array', maxItems: 20, items: str({ maxLength: 64 }) },
        },
        ['tool', 'seq'],
      ),
    },
    risk: { type: 'string', enum: ['read', 'write', 'delete'] },
    elevated: { type: 'boolean' },
    status: { type: 'string', enum: [...AI_WORKBENCH_PROPOSAL_STATUS_ENUM] },
    statusLabel: str(),
    proposalRevision: int({ minimum: 1 }),
    failureKind: { type: ['string', 'null'] },
    retryable: { type: 'boolean' },
    attempts: int({ minimum: 0 }),
    requiresConfirm: { type: 'boolean' },
    snapshotReserved: { type: 'boolean' },
    snapshotSize: { type: ['integer', 'null'] },
    snapshotTakenAt: { type: ['integer', 'null'] },
    decidedBy: { type: ['string', 'null'] },
    decidedAt: { type: ['integer', 'null'] },
    executedAt: { type: ['integer', 'null'] },
    execResult: PROPOSAL_EXEC_RESULT,
    createdBy: str(),
    createdAt: int({ minimum: 0 }),
    updatedAt: int({ minimum: 0 }),
  },
  [
    'id',
    'number',
    'toolName',
    'kind',
    'targetType',
    'title',
    'summary',
    'risk',
    'elevated',
    'status',
    'statusLabel',
    'proposalRevision',
    'requiresConfirm',
    'snapshotReserved',
  ],
);

/** 提案列表筛选（R1）：status / conversationId / runId 可组合；游标分页语义不变。 */
export const AI_WORKBENCH_PROPOSAL_LIST_QUERY = obj({
  status: { type: 'string', enum: [...AI_WORKBENCH_PROPOSAL_STATUS_ENUM] },
  conversationId: int({ minimum: 1 }),
  runId: int({ minimum: 1 }),
  limit: LIMIT,
  cursor: CURSOR,
});
export const AI_WORKBENCH_PROPOSAL_RESPONSE = obj({ data: PROPOSAL_VIEW }, ['data']);
export const AI_WORKBENCH_PROPOSAL_LIST_RESPONSE = obj(
  { data: { type: 'array', items: PROPOSAL_VIEW }, nextCursor: { type: ['integer', 'null'] } },
  ['data'],
);
export const AI_WORKBENCH_PROPOSAL_APPROVE_REQUEST = obj(
  { proposalRevision: int({ minimum: 1 }), confirm: { type: 'boolean' } },
  ['proposalRevision'],
);
export const AI_WORKBENCH_PROPOSAL_DECIDE_REQUEST = obj({ proposalRevision: int({ minimum: 1 }) }, [
  'proposalRevision',
]);
export const AI_WORKBENCH_TOOL_NAME_PARAMS = obj(
  { toolName: str({ minLength: 2, maxLength: 64, pattern: '^[a-z][a-z0-9_]{1,63}$' }) },
  ['toolName'],
);
export const AI_WORKBENCH_CAPABILITY_OVERRIDE_REQUEST = obj({
  enabled: { type: 'boolean' },
  descriptionOverride: str({ minLength: 20, maxLength: 300 }),
  roleVisibility: { type: 'array', maxItems: 32, items: str({ minLength: 1, maxLength: 64 }) },
});
export const AI_WORKBENCH_CAPABILITY_OVERRIDE_RESPONSE = obj(
  {
    data: obj(
      {
        toolName: str(),
        enabled: { type: 'boolean' },
        stale: { type: 'boolean' },
        roleVisibility: { type: 'array', items: str() },
      },
      ['toolName', 'enabled'],
    ),
  },
  ['data'],
);

export const AI_WORKBENCH_KNOWLEDGE_SEARCH_DECL = Object.freeze({
  ai: {
    tool: 'search_knowledge',
    description: SEARCH_KNOWLEDGE_DESCRIPTION,
    risk: 'read' as const,
    inputSchema: SEARCH_KNOWLEDGE_INPUT_SCHEMA,
  },
  aiReason: '只读文档检索：仅返回当前版本公开文档片段，不含凭据与地址',
});

export const AI_WORKBENCH_PROPOSAL_ROUTES = Object.freeze([
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/knowledge/search',
    operationId: 'aiWorkbenchKnowledgeSearch',
    ai: AI_WORKBENCH_KNOWLEDGE_SEARCH_DECL.ai,
    aiReason: AI_WORKBENCH_KNOWLEDGE_SEARCH_DECL.aiReason,
    summary: '知识块只读检索（工具与管理调试共用同一检索函数）',
    query: 'AiWorkbenchKnowledgeSearchQuery',
    success: { status: 200, schema: 'AiWorkbenchKnowledgeSearchResponse' },
    errors: [401, 403, 405, 422, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/proposals',
    operationId: 'aiWorkbenchProposalList',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.proposalRead,
    summary: '提案列表（摘要投影，不含快照正文）',
    query: 'AiWorkbenchProposalListQuery',
    success: { status: 200, schema: 'AiWorkbenchProposalListResponse' },
    errors: [401, 403, 405, 422, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/proposals/:id',
    operationId: 'aiWorkbenchProposalGet',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.proposalRead,
    summary: '提案详情（不回传快照正文）',
    query: 'EmptyQuery',
    params: 'AiWorkbenchIdParams',
    success: { status: 200, schema: 'AiWorkbenchProposalResponse' },
    errors: [401, 403, 404, 405, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/ai-workbench/proposals/:id/approve',
    operationId: 'aiWorkbenchProposalApprove',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.proposalStatus,
    summary: '批准提案并同步执行（高危提案需严格布尔 confirm）',
    query: 'EmptyQuery',
    params: 'AiWorkbenchIdParams',
    body: 'AiWorkbenchProposalApproveRequest',
    success: { status: 200, schema: 'AiWorkbenchProposalResponse' },
    errors: [401, 403, 404, 405, 409, 413, 415, 422, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/ai-workbench/proposals/:id/reject',
    operationId: 'aiWorkbenchProposalReject',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.proposalStatus,
    summary: '拒绝待审批提案',
    query: 'EmptyQuery',
    params: 'AiWorkbenchIdParams',
    body: 'AiWorkbenchProposalDecideRequest',
    success: { status: 200, schema: 'AiWorkbenchProposalResponse' },
    errors: [401, 403, 404, 405, 409, 413, 415, 422, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/ai-workbench/proposals/:id/cancel',
    operationId: 'aiWorkbenchProposalCancel',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.proposalStatus,
    summary: '取消待确认提案',
    query: 'EmptyQuery',
    params: 'AiWorkbenchIdParams',
    body: 'AiWorkbenchProposalDecideRequest',
    success: { status: 200, schema: 'AiWorkbenchProposalResponse' },
    errors: [401, 403, 404, 405, 409, 413, 415, 422, 500],
  },
  {
    method: 'PATCH',
    path: '/api/v1/ai-workbench/capabilities/:toolName',
    operationId: 'aiWorkbenchCapabilityOverride',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.capabilityOverride,
    summary: '管理员能力覆盖（启停 / 描述覆盖 / 角色可见性；写能力显式启用入口）',
    query: 'EmptyQuery',
    params: 'AiWorkbenchToolNameParams',
    body: 'AiWorkbenchCapabilityOverrideRequest',
    success: { status: 200, schema: 'AiWorkbenchCapabilityOverrideResponse' },
    errors: [401, 403, 404, 405, 413, 415, 422, 500],
  },
]);

export const AI_WORKBENCH_KNOWLEDGE_SEARCH_QUERY = obj(
  { q: str({ minLength: 2, maxLength: 200 }) },
  ['q'],
);
export const AI_WORKBENCH_KNOWLEDGE_SEARCH_RESPONSE = obj(
  {
    data: obj(
      {
        ready: { type: 'boolean' },
        message: str(),
        hits: {
          type: 'array',
          items: obj({ docPath: str(), title: str(), snippet: str(), version: str() }, [
            'docPath',
            'title',
            'snippet',
            'version',
          ]),
        },
      },
      ['ready', 'message', 'hits'],
    ),
  },
  ['data'],
);
export const AI_WORKBENCH_PROPOSAL_SCHEMAS = {
  AiWorkbenchProposalListQuery: AI_WORKBENCH_PROPOSAL_LIST_QUERY,
  AiWorkbenchProposalResponse: AI_WORKBENCH_PROPOSAL_RESPONSE,
  AiWorkbenchProposalListResponse: AI_WORKBENCH_PROPOSAL_LIST_RESPONSE,
  AiWorkbenchProposalApproveRequest: AI_WORKBENCH_PROPOSAL_APPROVE_REQUEST,
  AiWorkbenchProposalDecideRequest: AI_WORKBENCH_PROPOSAL_DECIDE_REQUEST,
  AiWorkbenchToolNameParams: AI_WORKBENCH_TOOL_NAME_PARAMS,
  AiWorkbenchCapabilityOverrideRequest: AI_WORKBENCH_CAPABILITY_OVERRIDE_REQUEST,
  AiWorkbenchCapabilityOverrideResponse: AI_WORKBENCH_CAPABILITY_OVERRIDE_RESPONSE,
  AiWorkbenchKnowledgeSearchQuery: AI_WORKBENCH_KNOWLEDGE_SEARCH_QUERY,
  AiWorkbenchKnowledgeSearchResponse: AI_WORKBENCH_KNOWLEDGE_SEARCH_RESPONSE,
};
