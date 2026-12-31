/*
 * AI 工作台配置契约（Phase 1 批次 4，契约草案端点 24/25 + 角色名单）：
 * - GET/PUT /api/v1/ai-workbench/config：模型三键（接口地址/模型/API Key）读取与保存；
 *   读取只回地址、模型、是否已配置密钥（布尔）与掩码——零明文零密钥回显（T23-02）；
 * - POST /api/v1/ai-workbench/config/test：连通测试，空请求体，只测已存配置（T23-01）；
 * - GET /api/v1/ai-workbench/roles：只读角色名单（能力开关角色取自接口下发名单，T23-03）。
 * 本前缀全部 config.ai:false（可改上游地址并携带存储密钥出站）、Cookie-only（policy.ts 逐条登记）。
 * 纯常量，不 import Fastify/db/service/环境。
 */

type Schema = Record<string, unknown>;
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const bool = (extra: Schema = {}): Schema => ({ type: 'boolean', ...extra });
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});

/** config.aiReason 唯一来源：路由 config 与契约 registry 复用同一字符串。 */
export const AI_WORKBENCH_CONFIG_REASONS = {
  /** 配置读写：改地址等于把存储密钥与对话内容指向新接收方（契约草案 §6）。 */
  config: '敏感：可改上游接口地址并携带已存储密钥出站，不暴露给模型上下文',
  /** 连通测试：携带已存密钥出站（继承旧设置级连通测试口径）。 */
  test: '敏感：会用已存储密钥向上游发起请求，不暴露给模型上下文',
  /** 角色管理读取（Phase 4 批 5）：返回角色提示词与工具 / 预算策略。 */
  roles: '敏感：工作台自身管理面，返回角色提示词与工具 / 预算策略',
  /** 角色管理写入（Phase 4 批 5）：可修改系统提示词、工具策略、模型与预算。 */
  rolesWrite:
    '敏感：可修改角色系统提示词、工具策略、模型与预算并改变运行时权限，不暴露给模型上下文',
} as const;

/** 配置读取响应：字段命名沿用设置视图（aiBaseUrl/aiModel/aiApiKeySet/aiApiKeyMask）。 */
export const AI_WORKBENCH_CONFIG_RESPONSE = obj(
  {
    data: obj(
      {
        aiBaseUrl: str({ maxLength: 2048 }),
        aiModel: str({ maxLength: 200 }),
        aiApiKeySet: bool(),
        aiApiKeyMask: str({ maxLength: 64 }),
      },
      ['aiBaseUrl', 'aiModel', 'aiApiKeySet', 'aiApiKeyMask'],
    ),
  },
  ['data'],
);

/**
 * 配置保存请求体（封闭，仅三键 + 清除语义；T23-01/02）：
 * - baseUrl/model 可省略（不变）；apiKey 可省略（不变）、空串拒绝 422；
 * - 清除密钥用显式 clearKey:true 且必须带 confirmClear:true（严格布尔）；
 * - clearKey 与 apiKey 互斥；改 baseUrl 且与当前值不同须同时提供新 apiKey，
 *   否则 422（路由校验，错误文案不回显提交值）。
 */
export const AI_WORKBENCH_CONFIG_UPDATE_REQUEST = obj(
  {
    aiBaseUrl: str({ minLength: 1, maxLength: 2048, pattern: '^https?://' }),
    aiModel: str({ minLength: 1, maxLength: 200 }),
    apiKey: str({ maxLength: 4096 }),
    clearKey: bool(),
    confirmClear: bool(),
  },
  [],
);

/** 保存响应与读取同形状（保存后回读投影）。 */
export const AI_WORKBENCH_CONFIG_UPDATE_RESPONSE = AI_WORKBENCH_CONFIG_RESPONSE;

/**
 * 连通测试响应（批次 5 自旧设置契约迁入）：{data:{ok,model,latencyMs}}。
 * schema 名保持 `AiTestResponse`（生成类型与前端引用不漂移）；旧设置的
 * 旧设置级连通测试端点已随旧助手下线删除。
 */
export const AI_TEST_RESPONSE = {
  type: 'object',
  required: ['data'],
  additionalProperties: false,
  properties: {
    data: {
      type: 'object',
      required: ['ok', 'model', 'latencyMs'],
      additionalProperties: false,
      properties: {
        ok: { const: true },
        model: { type: 'string', maxLength: 120 },
        latencyMs: { type: 'number', minimum: 0 },
      },
    },
  },
};

const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });

/** 角色条目（Phase 4 批 5，01 §4.2-b）：全字段、含停用角色；移除未填充的 description。 */
export const AI_WORKBENCH_ROLE_ITEM = obj(
  {
    id: int(),
    name: str(),
    builtin: bool(),
    enabled: bool(),
    modelOverride: { type: ['string', 'null'] },
    systemPrompt: str(),
    toolPolicy: { type: 'array', items: str() },
    budgetPolicy: { type: 'object', additionalProperties: true },
    revision: int(),
    createdAt: int(),
    updatedAt: int(),
  },
  [
    'id',
    'name',
    'builtin',
    'enabled',
    'modelOverride',
    'systemPrompt',
    'toolPolicy',
    'budgetPolicy',
    'revision',
    'createdAt',
    'updatedAt',
  ],
);

/** 角色列表响应：{data:{roles:[…]}}（含停用角色，按 id 升序）。 */
export const AI_WORKBENCH_ROLES_RESPONSE = obj(
  {
    data: obj(
      {
        roles: { type: 'array', items: AI_WORKBENCH_ROLE_ITEM },
      },
      ['roles'],
    ),
  },
  ['data'],
);

/** 角色创建请求体（封闭顶层键；字段细校验由服务层固定文案负责）。 */
export const AI_WORKBENCH_ROLE_CREATE_REQUEST = obj(
  {
    name: str(),
    systemPrompt: str(),
    modelOverride: { type: ['string', 'null'] },
    toolPolicy: { type: 'array', items: str() },
    budgetPolicy: { type: 'object', additionalProperties: true },
    enabled: bool(),
  },
  ['name', 'systemPrompt'],
);

/** 角色更新请求体（封闭顶层键；expectedRevision 乐观锁必填）。 */
export const AI_WORKBENCH_ROLE_UPDATE_REQUEST = obj(
  {
    expectedRevision: int({ minimum: 1 }),
    name: str(),
    systemPrompt: str(),
    modelOverride: { type: ['string', 'null'] },
    toolPolicy: { type: 'array', items: str() },
    budgetPolicy: { type: 'object', additionalProperties: true },
    enabled: bool(),
  },
  ['expectedRevision'],
);

export const AI_WORKBENCH_ROLE_RESPONSE = obj({ data: AI_WORKBENCH_ROLE_ITEM }, ['data']);

export const AI_WORKBENCH_CONFIG_ROUTES = Object.freeze([
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/config',
    operationId: 'aiWorkbenchConfigGet',
    ai: false,
    aiReason: AI_WORKBENCH_CONFIG_REASONS.config,
    summary: '读取工作台模型配置（只回地址、模型、密钥布尔与掩码）',
    query: 'EmptyQuery',
    success: { status: 200, schema: 'AiWorkbenchConfigResponse' },
    errors: [401, 403, 405, 422, 500],
  },
  {
    method: 'PUT',
    path: '/api/v1/ai-workbench/config',
    operationId: 'aiWorkbenchConfigUpdate',
    ai: false,
    aiReason: AI_WORKBENCH_CONFIG_REASONS.config,
    summary: '保存工作台模型配置（改地址须重填密钥；审计不含密钥值）',
    query: 'EmptyQuery',
    body: 'AiWorkbenchConfigUpdateRequest',
    success: { status: 200, schema: 'AiWorkbenchConfigUpdateResponse' },
    errors: [401, 403, 405, 413, 415, 422, 429, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/ai-workbench/config/test',
    operationId: 'aiWorkbenchConfigTest',
    ai: false,
    aiReason: AI_WORKBENCH_CONFIG_REASONS.test,
    summary: '测试已保存的工作台模型连接（空请求体，只测已存配置）',
    query: 'EmptyQuery',
    body: 'EmptyBody',
    success: { status: 200, schema: 'AiTestResponse' },
    errors: [400, 401, 403, 405, 413, 415, 422, 429, 500, 502, 504],
  },
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/roles',
    operationId: 'aiWorkbenchRoleList',
    ai: false,
    aiReason: AI_WORKBENCH_CONFIG_REASONS.roles,
    summary: '角色管理列表（全字段、含停用角色、按 id 升序）',
    query: 'EmptyQuery',
    success: { status: 200, schema: 'AiWorkbenchRolesResponse' },
    errors: [401, 403, 405, 422, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/ai-workbench/roles',
    operationId: 'aiWorkbenchRoleCreate',
    ai: false,
    aiReason: AI_WORKBENCH_CONFIG_REASONS.rolesWrite,
    summary: '创建自定义角色（字段校验、可见性残留检查与审计）',
    query: 'EmptyQuery',
    body: 'AiWorkbenchRoleCreateRequest',
    success: { status: 201, schema: 'AiWorkbenchRoleResponse' },
    errors: [401, 403, 405, 409, 413, 415, 422, 429, 500],
  },
  {
    method: 'PATCH',
    path: '/api/v1/ai-workbench/roles/:id',
    operationId: 'aiWorkbenchRoleUpdate',
    ai: false,
    aiReason: AI_WORKBENCH_CONFIG_REASONS.rolesWrite,
    summary: '更新角色（部分更新、改名级联可见性、expectedRevision 乐观锁）',
    query: 'EmptyQuery',
    params: 'AiWorkbenchIdParams',
    body: 'AiWorkbenchRoleUpdateRequest',
    success: { status: 200, schema: 'AiWorkbenchRoleResponse' },
    errors: [401, 403, 404, 405, 409, 413, 415, 422, 429, 500],
  },
  {
    method: 'DELETE',
    path: '/api/v1/ai-workbench/roles/:id',
    operationId: 'aiWorkbenchRoleDelete',
    ai: false,
    aiReason: AI_WORKBENCH_CONFIG_REASONS.rolesWrite,
    summary: '删除自定义角色（内置保护、被触发器引用拒绝、不触碰可见性名单）',
    query: 'EmptyQuery',
    params: 'AiWorkbenchIdParams',
    success: { status: 204, schema: null },
    errors: [401, 403, 404, 405, 409, 422, 429, 500],
  },
]);

export const AI_WORKBENCH_CONFIG_SCHEMAS = {
  AiTestResponse: AI_TEST_RESPONSE,
  AiWorkbenchConfigResponse: AI_WORKBENCH_CONFIG_RESPONSE,
  AiWorkbenchConfigUpdateRequest: AI_WORKBENCH_CONFIG_UPDATE_REQUEST,
  AiWorkbenchConfigUpdateResponse: AI_WORKBENCH_CONFIG_UPDATE_RESPONSE,
  AiWorkbenchRoleItem: AI_WORKBENCH_ROLE_ITEM,
  AiWorkbenchRolesResponse: AI_WORKBENCH_ROLES_RESPONSE,
  AiWorkbenchRoleCreateRequest: AI_WORKBENCH_ROLE_CREATE_REQUEST,
  AiWorkbenchRoleUpdateRequest: AI_WORKBENCH_ROLE_UPDATE_REQUEST,
  AiWorkbenchRoleResponse: AI_WORKBENCH_ROLE_RESPONSE,
};
