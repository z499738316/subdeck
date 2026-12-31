/* B3b resources 基础 schema（纯常量）：视图、请求与查询。 */
type Schema = Record<string, unknown>;

const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const bool = (extra: Schema = {}): Schema => ({ type: 'boolean', ...extra });
const arr = (items: Schema, extra: Schema = {}): Schema => ({ type: 'array', items, ...extra });
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});

const CONTROL_FREE_NAME = '^[^\\u0000-\\u001f\\u007f]+$';

export const RESOURCE_STATS = obj({
  bytes: int({ minimum: 0 }),
  lines: int({ minimum: 0 }),
  entries: int({ minimum: 0 }),
  sites: int({ minimum: 0 }),
  lives: int({ minimum: 0 }),
  rules: int({ minimum: 0 }),
  duplicates: int({ minimum: 0 }),
  missingName: int({ minimum: 0 }),
  protocol: str(),
  endpointTypes: arr(str()),
  model: str(),
  hasKey: bool(),
  ruleType: str(),
  multiRepo: bool(),
  urls: int({ minimum: 0 }),
  bookSources: int({ minimum: 0 }),
  feeds: int({ minimum: 0 }),
  categories: int({ minimum: 0 }),
});

export const RESOURCE_ENDPOINT = obj({
  name: str(),
  type: str(),
  path: str(),
  method: str({ enum: ['GET', 'POST'] }),
});

export const AI_PRICING = obj({
  mode: str({ enum: ['usage', 'per_request', 'per_unit', 'expression'] }),
  modeUnknown: bool(),
  expression: str(),
  input: { type: 'number', minimum: 0 },
  output: { type: 'number', minimum: 0 },
  cacheWrite: { type: 'number', minimum: 0 },
  cacheRead: { type: 'number', minimum: 0 },
  request: { type: 'number', minimum: 0 },
  multiplier: { type: 'number', minimum: 0 },
  configured: bool(),
  unit: str(),
  unitSize: int({ minimum: 0 }),
  unitPrice: { type: 'number', minimum: 0 },
});

export const AI_BUDGET = {
  type: ['object', 'null'],
  additionalProperties: false,
  properties: {
    enabled: bool(),
    dailyTokens: { type: ['integer', 'null'], minimum: 0 },
    monthlyTokens: { type: ['integer', 'null'], minimum: 0 },
    dailyCost: { type: ['number', 'null'], minimum: 0 },
    monthlyCost: { type: ['number', 'null'], minimum: 0 },
    softPercent: int({ minimum: 1, maximum: 100 }),
    hardAction: str({ enum: ['reject', 'warn'] }),
  },
};

const AI_MODEL_ENTRY = obj({
  model: str(),
  mappings: arr(str()),
  enabled: bool(),
  type: str(),
  endpoints: arr(RESOURCE_ENDPOINT),
  pricing: AI_PRICING,
  budget: AI_BUDGET,
});

export const RESOURCE_AI = obj({
  protocol: str(),
  endpoints: arr(RESOURCE_ENDPOINT),
  baseUrl: str(),
  model: str(),
  models: arr(AI_MODEL_ENTRY),
  modelType: str(),
  // typeConfig / limits 是动态键对象（按模型类型/用户自定义限制）；仅此两处放开。
  typeConfig: {},
  limits: {},
  auth: str({ enum: ['auto', 'bearer', 'x-api-key', 'none'] }),
  thinkingPolicy: str({ enum: ['auto', 'always', 'never'], default: 'auto' }),
  hasKey: bool(),
  pricing: AI_PRICING,
});

export const RESOURCE_TVBOX = {
  type: ['object', 'null'],
  additionalProperties: false,
  properties: {
    epgTemplate: str(),
    logoTemplate: str(),
  },
};

const RESOURCE_BASE = {
  id: int({ minimum: 1 }),
  slug: str(),
  name: str(),
  kind: str({ enum: ['rules', 'tvbox_json', 'legado_book_source', 'opml', 'raw', 'ai_model'] }),
  ruleType: str(),
  behavior: str(),
  format: str(),
  interval: int({ minimum: 60 }),
  description: str(),
  sourceUrl: str(),
  sourceAutoUpdate: bool(),
  sourceInterval: int(),
  sourceSyncedAt: str(),
  sourceCheckedAt: str(),
  sourceError: str(),
  ai: { ...RESOURCE_AI, type: ['object', 'null'] },
  tvbox: RESOURCE_TVBOX,
  enabled: bool(),
  revision: int({ minimum: 1 }),
  createdAt: str(),
  updatedAt: str(),
  stats: RESOURCE_STATS,
};

export const RESOURCE_SUMMARY = obj(RESOURCE_BASE, ['id', 'slug', 'name', 'kind', 'revision']);
export const RESOURCE_VIEW = obj({ ...RESOURCE_BASE, content: str() }, [
  'id',
  'slug',
  'name',
  'kind',
  'content',
  'revision',
]);

export const PAGINATION_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    page: int({ minimum: 1, maximum: 1_000_000 }),
    pageSize: int({ minimum: 1, maximum: 200 }),
  },
};

export const RESOURCES_LIST_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...PAGINATION_QUERY.properties,
    kind: str({ enum: ['rules', 'tvbox_json', 'legado_book_source', 'opml', 'raw', 'ai_model'] }),
    ruleType: str({ enum: ['proxy', 'replace', 'toc'] }),
    enabled: str({ enum: ['all', 'on', 'off'] }),
    model: str({
      enum: ['chat', 'embedding', 'rerank', 'tts', 'asr', 'image', 'video', 'moderation'],
    }),
    q: str({ maxLength: 100 }),
  },
};

export const RESOURCE_VALIDATION_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...PAGINATION_QUERY.properties,
    // 批次 5（裁决 5 / T26-01）：HTTP 端点仍接受既有 q（行为零改动）；
    // 能力声明入参不含 q（见 ai-workbench/tools/schemas.ts validate_resource）。
    q: str({ maxLength: 100 }),
  },
};

// 批次 6（01 §4.1 #1）：规则审计只收资源编号；能力声明入参同源（analyze_mihomo_rules）。
export const RESOURCE_RULES_AUDIT_QUERY = obj(
  { resourceId: int({ minimum: 1, maximum: 999999999999 }) },
  ['resourceId'],
);

export const RULE_FORMAT_PREVIEW_QUERY = obj(
  {
    format: str({
      enum: [
        'mihomo-text',
        'mihomo-yaml',
        'sing-box',
        'adguard',
        'quantumultx',
        'qx',
        'quantumultx-text',
      ],
    }),
    resourceId: int({ minimum: 1 }),
    aggregateId: int({ minimum: 1 }),
    strategy: str({ maxLength: 80 }),
  },
  ['format'],
);

export const AVAILABILITY_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    range: str({ enum: ['24h', '7d', '30d'] }),
    tzMinutes: int({ minimum: -1439, maximum: 1439 }),
    model: str({ maxLength: 200 }),
  },
};

export const VERSION_DIFF_QUERY = obj({ from: int({ minimum: 1 }), to: int({ minimum: 1 }) }, [
  'from',
  'to',
]);

export const RESOURCE_AI_INPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    protocol: str(),
    endpoints: arr(RESOURCE_ENDPOINT),
    baseUrl: str({ maxLength: 2048 }),
    model: str({ maxLength: 200 }),
    models: arr(AI_MODEL_ENTRY),
    modelType: str(),
    typeConfig: {},
    limits: {},
    auth: str({ enum: ['auto', 'bearer', 'x-api-key', 'none'] }),
    // 输入契约不带 default：Fastify AJV useDefaults 会把默认值注入部分 ai 更新，
    // 覆盖既有 thinkingPolicy；缺省默认 auto 由服务端创建/更新路径保证。
    thinkingPolicy: str({ enum: ['auto', 'always', 'never'] }),
    pricing: AI_PRICING,
    apiKey: str({ maxLength: 4096 }),
    clearKey: bool(),
  },
};

const CREATE_FIELDS = {
  name: str({ minLength: 1, maxLength: 80, pattern: CONTROL_FREE_NAME }),
  kind: str({ enum: ['rules', 'tvbox_json', 'legado_book_source', 'opml', 'raw', 'ai_model'] }),
  slug: str({ maxLength: 56 }),
  ruleType: str({ enum: ['proxy', 'replace', 'toc'] }),
  behavior: str({ enum: ['classical', 'domain', 'ipcidr'] }),
  format: str({ enum: ['text', 'yaml'] }),
  interval: int({ minimum: 60, maximum: 2_592_000 }),
  description: str({ maxLength: 500 }),
  content: str(),
  sourceUrl: str({ maxLength: 2048 }),
  sourceAutoUpdate: bool(),
  sourceInterval: int({ minimum: 300, maximum: 2_592_000 }),
  enabled: bool(),
  ai: RESOURCE_AI_INPUT,
};

export const RESOURCE_CREATE = obj(CREATE_FIELDS, ['name', 'kind']);
export const RESOURCE_UPDATE = obj(CREATE_FIELDS, ['name']);

export const IMPORT_REQUEST = obj(
  {
    url: str({ maxLength: 2048 }),
    kind: str({ enum: ['rules', 'tvbox_json', 'legado_book_source', 'opml', 'raw'] }),
    ruleType: str({ enum: ['proxy', 'replace', 'toc'] }),
  },
  ['url', 'kind'],
);

export const UPSTREAM_KEY_CREATE = obj(
  {
    name: str({ minLength: 1, maxLength: 60, pattern: CONTROL_FREE_NAME }),
    key: str({ minLength: 1, maxLength: 4096 }),
    enabled: bool(),
  },
  ['key'],
);

export const UPSTREAM_KEY_UPDATE = obj({
  name: str({ minLength: 1, maxLength: 60, pattern: CONTROL_FREE_NAME }),
  key: str({ minLength: 1, maxLength: 4096 }),
  enabled: bool(),
});

export const UPSTREAM_KEY_ORDER = obj(
  { ids: arr(int({ minimum: 1 }), { minItems: 1, maxItems: 10 }) },
  ['ids'],
);

export const UPSTREAM_KEY_TEST = obj({ modelRowId: int({ minimum: 0 }) });

export const TVBOX_TEMPLATES = obj({
  epgTemplate: str({ maxLength: 500 }),
  logoTemplate: str({ maxLength: 500 }),
});

export const RESOURCE_ID_PARAMS = obj({ id: int({ minimum: 1 }) }, ['id']);
export const RESOURCE_VERSION_PARAMS = obj(
  { id: int({ minimum: 1 }), versionId: int({ minimum: 1 }) },
  ['id', 'versionId'],
);
export const RESOURCE_KEY_PARAMS = obj({ id: int({ minimum: 1 }), keyId: int({ minimum: 1 }) }, [
  'id',
  'keyId',
]);
