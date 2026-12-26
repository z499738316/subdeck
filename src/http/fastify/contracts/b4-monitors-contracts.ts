/*
 * 3.0-B4 monitors 管理契约（纯常量）。
 * 视图只给 targetSummary；完整 target 只在 reveal 响应出现。
 */
import { B4_STATUS_PAGE_VIEW } from './b4-common-contracts.js';
import { writeDecl } from './ai-workbench-write-decls.js';
import {
  TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS,
} from '../../../modules/ai-workbench/tools/schemas.js';

const NULLABLE_NUMBER = { type: ['number', 'null'] };
const NULLABLE_STRING = { type: ['string', 'null'] };

/** 首批 AI 能力声明常量在本文件导出，契约条目与路由 config 共用同一份。 */
const READ_ONLY_REASON = '只读业务查询：不含凭据与出站地址，出参经白名单投影后开放';

export const B4_MONITOR_ASSERTIONS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    bodyContains: { type: 'string', maxLength: 200 },
    bodyNotContains: { type: 'string', maxLength: 200 },
    json: {
      type: 'object',
      additionalProperties: false,
      required: ['path', 'mode'],
      properties: {
        path: { type: 'string', maxLength: 256 },
        mode: { type: 'string', enum: ['exists', 'equals'] },
        value: {
          anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }, { type: 'null' }],
        },
      },
    },
    header: {
      type: 'object',
      additionalProperties: false,
      required: ['name'],
      properties: {
        name: { type: 'string', maxLength: 64 },
        value: { type: 'string', maxLength: 200 },
      },
    },
    maxResponseMs: { type: 'integer', minimum: 100, maximum: 60000 },
  },
};

export const B4_MONITOR_MAINTENANCE = {
  type: ['object', 'null'],
  additionalProperties: false,
  required: ['title', 'endsAt'],
  properties: { title: { type: 'string' }, endsAt: { type: 'string' } },
};

export const B4_MONITOR_HEARTBEAT = {
  type: 'object',
  additionalProperties: false,
  required: ['status', 'checkedAt', 'responseMs', 'attempts', 'errorType', 'httpStatus'],
  properties: {
    status: { type: 'string', enum: ['up', 'down'] },
    checkedAt: { type: 'string' },
    responseMs: NULLABLE_NUMBER,
    attempts: { type: 'integer' },
    errorType: { type: 'string' },
    httpStatus: { type: 'integer' },
  },
};

export const B4_MONITOR_VIEW = {
  type: 'object',
  additionalProperties: false,
  required: [
    'id',
    'name',
    'group',
    'type',
    'status',
    'targetSummary',
    'method',
    'expectedStatus',
    'intervalSeconds',
    'timeoutSeconds',
    'retries',
    'notifyEnabled',
    'enabled',
    'lastCheckedAt',
    'lastResponseMs',
    'lastErrorType',
    'lastFailureReason',
    'lastHttpStatus',
    'certExpiresAt',
    'assertionCount',
    'assertions',
    'maintenance',
    'availability24h',
    'availability30d',
    'heartbeats',
  ],
  properties: {
    id: { type: 'integer' },
    name: { type: 'string' },
    group: { type: 'string' },
    type: { type: 'string', enum: ['http', 'tcp', 'ping'] },
    status: { type: 'string', enum: ['up', 'down', 'pending', 'paused', 'unsupported'] },
    targetSummary: { type: 'string' },
    method: { type: 'string' },
    expectedStatus: { type: 'integer' },
    intervalSeconds: { type: 'integer' },
    timeoutSeconds: { type: 'integer' },
    retries: { type: 'integer' },
    notifyEnabled: { type: 'boolean' },
    enabled: { type: 'boolean' },
    lastCheckedAt: NULLABLE_STRING,
    lastResponseMs: NULLABLE_NUMBER,
    lastErrorType: { type: 'string' },
    lastFailureReason: { type: 'string' },
    lastHttpStatus: { type: 'integer' },
    certExpiresAt: NULLABLE_STRING,
    assertionCount: { type: 'integer', minimum: 0, maximum: 5 },
    assertions: { ...B4_MONITOR_ASSERTIONS, type: ['object', 'null'] },
    maintenance: { $ref: '#/components/schemas/B4MonitorMaintenance' },
    availability24h: NULLABLE_NUMBER,
    availability30d: NULLABLE_NUMBER,
    heartbeats: { type: 'array', items: { $ref: '#/components/schemas/B4MonitorHeartbeat' } },
  },
};

export const B4_MONITOR_DETAIL_VIEW = {
  ...B4_MONITOR_VIEW,
  required: [...B4_MONITOR_VIEW.required, 'chart', 'lastNotification'],
  properties: {
    ...B4_MONITOR_VIEW.properties,
    chart: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['at', 'ms'],
        properties: { at: { type: 'integer' }, ms: { type: 'integer' } },
      },
    },
    lastNotification: {
      type: 'object',
      additionalProperties: false,
      required: ['result', 'detail', 'at'],
      properties: {
        result: { type: 'string', enum: ['success', 'failed', 'skipped', 'none'] },
        detail: { type: 'string' },
        at: NULLABLE_STRING,
      },
    },
  },
};

export const B4_MONITOR_SUMMARY = {
  type: 'object',
  additionalProperties: false,
  required: ['total', 'up', 'down', 'paused', 'unsupported', 'pending', 'overall'],
  properties: {
    total: { type: 'integer' },
    up: { type: 'integer' },
    down: { type: 'integer' },
    paused: { type: 'integer' },
    unsupported: { type: 'integer' },
    pending: { type: 'integer' },
    overall: { type: 'string', enum: ['normal', 'abnormal', 'checking', 'none'] },
  },
};

export const B4_MONITOR_LIST_RESPONSE = {
  type: 'object',
  additionalProperties: false,
  required: ['data', 'pagination', 'meta'],
  properties: {
    data: { type: 'array', items: { $ref: '#/components/schemas/B4MonitorView' } },
    pagination: { $ref: '#/components/schemas/Pagination' },
    meta: {
      type: 'object',
      additionalProperties: false,
      required: ['summary', 'pingSupported', 'notifyMissing', 'statusPage'],
      properties: {
        summary: { $ref: '#/components/schemas/B4MonitorSummary' },
        pingSupported: { type: 'boolean' },
        notifyMissing: { type: 'boolean' },
        statusPage: { $ref: '#/components/schemas/B4StatusPageView' },
      },
    },
  },
};

export const B4_MONITOR_RESPONSE = {
  type: 'object',
  additionalProperties: false,
  required: ['data'],
  properties: { data: { $ref: '#/components/schemas/B4MonitorView' } },
};

export const B4_MONITOR_DETAIL_RESPONSE = {
  type: 'object',
  additionalProperties: false,
  required: ['data'],
  properties: { data: { $ref: '#/components/schemas/B4MonitorDetailView' } },
};

export const B4_MONITOR_CREATE = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'type', 'target'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 32 },
    type: { type: 'string', enum: ['http', 'tcp', 'ping'] },
    target: { type: 'string', minLength: 1, maxLength: 2000 },
    group: { type: 'string', maxLength: 20 },
    enabled: { type: 'boolean' },
    notifyEnabled: { type: 'boolean' },
    intervalSeconds: { type: 'integer' },
    timeoutSeconds: { type: 'integer' },
    retries: { type: 'integer' },
    method: { type: 'string', enum: ['GET', 'HEAD'] },
    expectedStatus: { type: 'integer', minimum: 100, maximum: 599 },
    assertions: B4_MONITOR_ASSERTIONS,
  },
};

export const B4_MONITOR_UPDATE = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 32 },
    type: { type: 'string', enum: ['http', 'tcp', 'ping'] },
    target: { type: 'string', minLength: 1, maxLength: 2000 },
    group: { type: 'string', maxLength: 20 },
    notifyEnabled: { type: 'boolean' },
    intervalSeconds: { type: 'integer' },
    timeoutSeconds: { type: 'integer' },
    retries: { type: 'integer' },
    method: { type: 'string', enum: ['GET', 'HEAD'] },
    expectedStatus: { type: 'integer', minimum: 100, maximum: 599 },
    assertions: B4_MONITOR_ASSERTIONS,
    confirmTargetChange: { type: 'boolean' },
  },
};

export const B4_MONITOR_ENABLED = {
  type: 'object',
  additionalProperties: false,
  required: ['enabled'],
  properties: { enabled: { type: 'boolean' } },
};

export const B4_MONITOR_TARGET_REVEAL_RESPONSE = {
  type: 'object',
  additionalProperties: false,
  required: ['data'],
  properties: {
    data: {
      type: 'object',
      additionalProperties: false,
      required: ['target'],
      properties: { target: { type: 'string' } },
    },
  },
};

export const B4_MONITOR_PAGINATION_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    page: { type: 'integer', minimum: 1, maximum: 1_000_000 },
    pageSize: { type: 'integer', minimum: 1, maximum: 200 },
  },
};

export const B4_MONITOR_DELETE_QUERY = {
  type: 'object',
  additionalProperties: false,
  required: ['confirmName'],
  properties: { confirmName: { type: 'string', maxLength: 32 } },
};

export const B4_MONITOR_ID_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: { id: { type: 'string', pattern: '^[1-9][0-9]{0,11}$' } },
};

const ID_PATH = '/:id';
const COMMON_ERRORS = [401, 403, 405, 413, 415, 422, 500];

export const SCHEMAS = {
  B4MonitorHeartbeat: B4_MONITOR_HEARTBEAT,
  B4MonitorAssertions: B4_MONITOR_ASSERTIONS,
  B4MonitorMaintenance: B4_MONITOR_MAINTENANCE,
  B4MonitorView: B4_MONITOR_VIEW,
  B4MonitorDetailView: B4_MONITOR_DETAIL_VIEW,
  B4MonitorSummary: B4_MONITOR_SUMMARY,
  B4MonitorListResponse: B4_MONITOR_LIST_RESPONSE,
  B4MonitorResponse: B4_MONITOR_RESPONSE,
  B4MonitorDetailResponse: B4_MONITOR_DETAIL_RESPONSE,
  B4MonitorCreate: B4_MONITOR_CREATE,
  B4MonitorUpdate: B4_MONITOR_UPDATE,
  B4MonitorEnabled: B4_MONITOR_ENABLED,
  B4MonitorTargetRevealResponse: B4_MONITOR_TARGET_REVEAL_RESPONSE,
  B4MonitorPaginationQuery: B4_MONITOR_PAGINATION_QUERY,
  B4MonitorDeleteQuery: B4_MONITOR_DELETE_QUERY,
  B4MonitorIdParams: B4_MONITOR_ID_PARAMS,
  B4StatusPageView: B4_STATUS_PAGE_VIEW,
};

type AiCapability = {
  tool: string;
  description: string;
  risk: 'read';
  inputSchema: Record<string, unknown>;
};
type AiDeclEntry = { ai: AiCapability; aiReason: string };
export const MONITORS_AI_DECLS: Record<'monitorsList', AiDeclEntry> = {
  monitorsList: {
    ai: {
      tool: 'list_monitors',
      description: TOOL_DESCRIPTIONS.list_monitors,
      risk: 'read',
      inputSchema: TOOL_INPUT_SCHEMAS.list_monitors,
    },
    aiReason: READ_ONLY_REASON,
  },
};

export const ROUTES = [
  {
    method: 'GET',
    path: '/api/v1/monitors',
    operationId: 'monitorsList',
    ai: MONITORS_AI_DECLS.monitorsList.ai,
    aiReason: MONITORS_AI_DECLS.monitorsList.aiReason,
    summary: '服务监控列表（分页 + 汇总）',
    query: 'B4MonitorPaginationQuery',
    success: { status: 200, schema: 'B4MonitorListResponse' },
    errors: COMMON_ERRORS,
  },
  {
    method: 'POST',
    path: '/api/v1/monitors',
    operationId: 'monitorsCreate',
    ai: writeDecl('monitorsCreate').ai,
    aiReason: writeDecl('monitorsCreate').aiReason,
    summary: '创建服务监控',
    query: 'EmptyQuery',
    body: 'B4MonitorCreate',
    success: { status: 201, schema: 'B4MonitorResponse' },
    errors: [401, 403, 405, 409, 413, 415, 422, 429, 500, 503],
  },
  {
    method: 'GET',
    path: `/api/v1/monitors${ID_PATH}`,
    operationId: 'monitorsGet',
    ai: false,
    aiReason: '业务接口：是否开放给 AI 工作台另行评估',
    summary: '服务监控详情（chart + lastNotification）',
    query: 'EmptyQuery',
    params: 'B4MonitorIdParams',
    success: { status: 200, schema: 'B4MonitorDetailResponse' },
    errors: COMMON_ERRORS,
  },
  {
    method: 'PUT',
    path: `/api/v1/monitors${ID_PATH}`,
    operationId: 'monitorsUpdate',
    ai: writeDecl('monitorsUpdate').ai,
    aiReason: writeDecl('monitorsUpdate').aiReason,
    summary: '更新服务监控（目标变更需确认）',
    query: 'EmptyQuery',
    params: 'B4MonitorIdParams',
    body: 'B4MonitorUpdate',
    success: { status: 200, schema: 'B4MonitorResponse' },
    errors: [401, 403, 405, 409, 413, 415, 422, 429, 500, 503],
  },
  {
    method: 'DELETE',
    path: `/api/v1/monitors${ID_PATH}`,
    operationId: 'monitorsDelete',
    ai: false,
    aiReason: '业务接口：是否开放给 AI 工作台另行评估',
    summary: '删除服务监控（confirmName）',
    query: 'B4MonitorDeleteQuery',
    params: 'B4MonitorIdParams',
    success: { status: 204, schema: null },
    errors: [401, 403, 405, 409, 413, 415, 422, 429, 500],
  },
  {
    method: 'PUT',
    path: `/api/v1/monitors${ID_PATH}/enabled`,
    operationId: 'monitorsEnabled',
    ai: writeDecl('monitorsEnabled').ai,
    aiReason: writeDecl('monitorsEnabled').aiReason,
    summary: '启用/暂停服务监控（严格布尔）',
    query: 'EmptyQuery',
    params: 'B4MonitorIdParams',
    body: 'B4MonitorEnabled',
    success: { status: 200, schema: 'B4MonitorResponse' },
    errors: [401, 403, 405, 413, 415, 422, 429, 500],
  },
  {
    method: 'POST',
    path: `/api/v1/monitors${ID_PATH}/secrets/target/reveal`,
    operationId: 'monitorsRevealTarget',
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '读取监控目标明文（审计 + no-store）',
    query: 'EmptyQuery',
    params: 'B4MonitorIdParams',
    body: 'EmptyBody',
    success: { status: 200, schema: 'B4MonitorTargetRevealResponse' },
    errors: [401, 403, 405, 413, 415, 422, 429, 500, 503],
  },
  {
    method: 'GET',
    path: `/api/v1/monitors${ID_PATH}/metrics`,
    operationId: 'monitorsMetrics',
    ai: false,
    aiReason: '业务接口：是否开放给 AI 工作台另行评估',
    summary: '服务监控长期指标',
    query: 'B4MetricsQuery',
    params: 'B4MonitorIdParams',
    success: { status: 200, schema: 'B4MetricsResponse' },
    errors: [401, 403, 405, 422, 500, 503],
  },
];
