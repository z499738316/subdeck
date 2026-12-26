/*
 * AI 请求采样契约（4.11.0）：配置、脱敏样本列表/详情与清空。
 * 只描述白名单字段；不出现 prompt/正文/工具/密钥/IP/UA/URL。
 * 纯常量，不 import Fastify/db/service/环境。
 */
import { PAGINATION } from './common-contracts.js';

export const AI_SAMPLING_RANGES = ['1h', '6h', '24h', '72h', 'all'];
export const AI_SAMPLING_RESULTS = ['all', 'success', 'failed', 'aborted'];
export const AI_SAMPLING_ERROR_CATEGORIES = [
  'stream_mid_error',
  'upstream_rate_limited',
  'upstream_rejected',
  'upstream_auth_address',
  'upstream_unavailable',
  'gateway_internal',
  'client_abort',
];
export const AI_SAMPLING_TOTAL_LIMIT = 20_000;
export const AI_SAMPLING_PAGE_SIZE = 50;

type Schema = Record<string, unknown>;

const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const num = (extra: Schema = {}): Schema => ({ type: 'number', ...extra });
const bool = (extra: Schema = {}): Schema => ({ type: 'boolean', ...extra });
const arr = (items: Schema, extra: Schema = {}): Schema => ({ type: 'array', items, ...extra });
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});

export const AI_SAMPLING_CONFIG_VIEW = obj(
  {
    enabled: bool(),
    ratioPercent: int({ minimum: 1, maximum: 100 }),
    maxPerHour: int({ minimum: 1, maximum: 1000 }),
    retentionHours: int({ minimum: 1, maximum: 72 }),
    maxTotal: int({ minimum: 1 }),
  },
  ['enabled', 'ratioPercent', 'maxPerHour', 'retentionHours', 'maxTotal'],
);

export const AI_SAMPLING_CONFIG_UPDATE = obj(
  {
    enabled: bool(),
    ratioPercent: int({ minimum: 1, maximum: 100 }),
    maxPerHour: int({ minimum: 1, maximum: 1000 }),
    retentionHours: int({ minimum: 1, maximum: 72 }),
  },
  ['enabled', 'ratioPercent', 'maxPerHour', 'retentionHours'],
);

export const AI_SAMPLING_SAMPLE_VIEW = obj(
  {
    id: int({ minimum: 1 }),
    createdAt: str(),
    requestId: str(),
    aggregateId: int({ minimum: 0 }),
    aggregateName: str(),
    resourceId: int({ minimum: 0 }),
    resourceName: str(),
    clientModel: str(),
    upstreamModel: str(),
    protocol: str(),
    endpointType: str(),
    isStream: bool(),
    candidateIndex: int({ minimum: 0 }),
    attempts: int({ minimum: 0 }),
    upstreamStatus: int({ minimum: 0 }),
    clientStatus: int({ minimum: 0 }),
    responseType: str(),
    usageSource: str(),
    firstByteMs: int({ minimum: 0 }),
    durationMs: int({ minimum: 0 }),
    inputTokens: int({ minimum: 0 }),
    outputTokens: int({ minimum: 0 }),
    cacheReadTokens: int({ minimum: 0 }),
    cacheWriteTokens: int({ minimum: 0 }),
    messageCount: int({ minimum: 0 }),
    hasSystem: bool(),
    toolCount: int({ minimum: 0 }),
    maxTokens: int({ minimum: 0 }),
    stopReason: str(),
    errorCategory: str(),
    upstreamErrorStatus: int({ minimum: 0 }),
    streamError: bool(),
    abortStage: str(),
  },
  [
    'id',
    'createdAt',
    'requestId',
    'aggregateId',
    'aggregateName',
    'resourceId',
    'resourceName',
    'clientModel',
    'upstreamModel',
    'protocol',
    'endpointType',
    'isStream',
    'candidateIndex',
    'attempts',
    'upstreamStatus',
    'clientStatus',
    'responseType',
    'usageSource',
    'firstByteMs',
    'durationMs',
    'inputTokens',
    'outputTokens',
    'cacheReadTokens',
    'cacheWriteTokens',
    'messageCount',
    'hasSystem',
    'toolCount',
    'maxTokens',
    'stopReason',
    'errorCategory',
    'upstreamErrorStatus',
    'streamError',
    'abortStage',
  ],
);

const AI_SAMPLING_FACETS = obj(
  {
    aggregates: arr(str()),
    models: arr(str()),
  },
  ['aggregates', 'models'],
);

export const AI_SAMPLING_LIST_QUERY = obj({
  range: str({ enum: AI_SAMPLING_RANGES }),
  aggregate: str({ maxLength: 120 }),
  model: str({ maxLength: 120 }),
  result: str({ enum: AI_SAMPLING_RESULTS }),
  errorCategory: str({ enum: AI_SAMPLING_ERROR_CATEGORIES }),
  q: str({ maxLength: 64 }),
  page: int({ minimum: 1, maximum: 1_000_000 }),
  pageSize: int({ minimum: 1, maximum: 200 }),
});

export const AI_SAMPLING_LIST_RESPONSE = obj(
  {
    data: arr(AI_SAMPLING_SAMPLE_VIEW),
    pagination: PAGINATION,
    meta: obj(
      {
        total: int({ minimum: 0 }),
        earliest: str(),
        retentionHours: int({ minimum: 1, maximum: 72 }),
        maxTotal: int({ minimum: 1 }),
        facets: AI_SAMPLING_FACETS,
      },
      ['total', 'earliest', 'retentionHours', 'maxTotal', 'facets'],
    ),
  },
  ['data', 'pagination', 'meta'],
);

export const AI_SAMPLING_SAMPLE_ID_PARAMS = obj({ id: str({ pattern: '^[1-9][0-9]{0,11}$' }) }, [
  'id',
]);

export const AI_SAMPLING_SAMPLE_RESPONSE = obj({ data: AI_SAMPLING_SAMPLE_VIEW }, ['data']);

export const AI_SAMPLING_CONFIG_RESPONSE = obj({ data: AI_SAMPLING_CONFIG_VIEW }, ['data']);

export const AI_SAMPLING_CLEAR_RESPONSE = obj(
  { data: obj({ deleted: int({ minimum: 0 }) }, ['deleted']) },
  ['data'],
);

export const AI_SAMPLING_SCHEMAS = {
  AiSamplingConfigView: AI_SAMPLING_CONFIG_VIEW,
  AiSamplingConfigUpdate: AI_SAMPLING_CONFIG_UPDATE,
  AiSamplingSampleView: AI_SAMPLING_SAMPLE_VIEW,
  AiSamplingListQuery: AI_SAMPLING_LIST_QUERY,
  AiSamplingListResponse: AI_SAMPLING_LIST_RESPONSE,
  AiSamplingSampleIdParams: AI_SAMPLING_SAMPLE_ID_PARAMS,
  AiSamplingSampleResponse: AI_SAMPLING_SAMPLE_RESPONSE,
  AiSamplingConfigResponse: AI_SAMPLING_CONFIG_RESPONSE,
  AiSamplingClearResponse: AI_SAMPLING_CLEAR_RESPONSE,
};

const AUTH_ERRORS = [401, 403, 405, 413, 415, 422, 500];
const READ_ERRORS = [401, 403, 405, 422, 500];

export const AI_SAMPLING_ROUTES = Object.freeze([
  {
    method: 'GET',
    path: '/api/v1/ai/sampling/config',
    operationId: 'aiSamplingConfigGet',
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: 'AI 采样配置（Cookie-only）',
    query: 'EmptyQuery',
    success: { status: 200, schema: 'AiSamplingConfigResponse' },
    errors: READ_ERRORS,
  },
  {
    method: 'PUT',
    path: '/api/v1/ai/sampling/config',
    operationId: 'aiSamplingConfigUpdate',
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '保存 AI 采样配置（Cookie-only）',
    query: 'EmptyQuery',
    body: 'AiSamplingConfigUpdate',
    success: { status: 200, schema: 'AiSamplingConfigResponse' },
    errors: AUTH_ERRORS,
  },
  {
    method: 'GET',
    path: '/api/v1/ai/sampling/samples',
    operationId: 'aiSamplingSampleList',
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: 'AI 采样列表（Cookie-only）',
    query: 'AiSamplingListQuery',
    success: { status: 200, schema: 'AiSamplingListResponse' },
    errors: READ_ERRORS,
  },
  {
    method: 'GET',
    path: '/api/v1/ai/sampling/samples/:id',
    operationId: 'aiSamplingSampleGet',
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: 'AI 采样详情（Cookie-only）',
    params: 'AiSamplingSampleIdParams',
    query: 'EmptyQuery',
    success: { status: 200, schema: 'AiSamplingSampleResponse' },
    errors: [...READ_ERRORS, 404],
  },
  {
    method: 'POST',
    path: '/api/v1/ai/sampling/clear',
    operationId: 'aiSamplingClear',
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '清空 AI 采样数据（Cookie-only）',
    query: 'EmptyQuery',
    body: 'EmptyBody',
    success: { status: 200, schema: 'AiSamplingClearResponse' },
    errors: AUTH_ERRORS,
  },
]);

export { num, obj, str };
