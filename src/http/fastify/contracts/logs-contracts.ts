/*
 * B3a 日志查询契约（纯常量）：access/audit 查询参数与响应包裹。
 * 不 import Fastify/db/service/环境。
 */
import { PAGINATION } from './common-contracts.js';
import {
  ATTRIBUTION_ERROR_CATEGORIES,
  ATTRIBUTION_RESULTS,
  ATTRIBUTION_SKIP_REASONS,
} from '../../../shared/ai/attribution.js';
import {
  TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS,
} from '../../../modules/ai-workbench/tools/schemas.js';

export const ACCESS_LOG_RANGES = ['24h', '7d', '30d', '90d', '180d', '365d'];
export const ACCESS_LOG_KINDS = [
  'subscription',
  'rules',
  'replacerule',
  'tocrule',
  'tvbox',
  'booksource',
  'raw',
  'ai',
  'family',
];
export const ACCESS_LOG_STATUS = ['all', 'success', 'error'];
export const AUDIT_LOG_RANGES = ['7d', '30d', '90d', 'all'];
export const TRAFFIC_RANGES = ['24h', '7d', '30d'];

export const ACCESS_LOG_QUERY = {
  type: 'object',
  properties: {
    page: { type: 'integer', minimum: 1, maximum: 1_000_000 },
    pageSize: { type: 'integer', minimum: 1, maximum: 200 },
    range: { type: 'string', enum: ACCESS_LOG_RANGES },
    kind: { type: 'string', enum: ACCESS_LOG_KINDS },
    status: { type: 'string', enum: ACCESS_LOG_STATUS },
    q: { type: 'string', maxLength: 100 },
    model: { type: 'string', maxLength: 120 },
    stream: { type: 'boolean' },
    resourceId: { type: 'integer', minimum: 1, maximum: 2_147_483_647 },
    resourceSlug: { type: 'string', maxLength: 200 },
    channel: { type: 'string', maxLength: 200 },
    accessKeyId: { type: 'integer', minimum: 1, maximum: 2_147_483_647 },
    retried: { type: 'boolean' },
    failover: { type: 'boolean' },
    errorCategory: { type: 'string', enum: [...ATTRIBUTION_ERROR_CATEGORIES] },
  },
};

export const ACCESS_LOG_ID_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: {
    id: { type: 'string', pattern: '^[1-9][0-9]{0,11}$' },
  },
};

export const AUDIT_LOG_QUERY = {
  type: 'object',
  properties: {
    page: { type: 'integer', minimum: 1, maximum: 1_000_000 },
    pageSize: { type: 'integer', minimum: 1, maximum: 200 },
    range: { type: 'string', enum: AUDIT_LOG_RANGES },
    q: { type: 'string', maxLength: 100 },
  },
};

export const AUDIT_EXPORT_QUERY = {
  type: 'object',
  properties: {
    range: { type: 'string', enum: AUDIT_LOG_RANGES },
    q: { type: 'string', maxLength: 100 },
  },
};

export const TRAFFIC_QUERY = {
  type: 'object',
  properties: {
    range: { type: 'string', enum: TRAFFIC_RANGES },
    tzMinutes: { type: 'integer', minimum: -1439, maximum: 1439 },
  },
};

const DETAIL_OR_NULL = {
  type: ['object', 'null'],
  additionalProperties: true,
};

export const ACCESS_LOG_ITEM = {
  type: 'object',
  required: [
    'id',
    'createdAt',
    'kind',
    'targetType',
    'targetId',
    'targetName',
    'slug',
    'variant',
    'method',
    'path',
    'status',
    'bytes',
    'durationMs',
    'ip',
    'userAgent',
    'model',
    'upstreamModel',
    'inputTokens',
    'outputTokens',
    'isStream',
    'firstByteMs',
    'channelName',
    'requestId',
    'accessKeyId',
    'accessKeyName',
    'accessKeyMask',
    'detail',
  ],
  additionalProperties: false,
  properties: {
    id: { type: 'integer' },
    createdAt: { type: 'string' },
    kind: { type: 'string' },
    targetType: { type: 'string' },
    targetId: { type: ['integer', 'null'] },
    targetName: { type: 'string' },
    slug: { type: 'string' },
    variant: { type: 'string' },
    method: { type: 'string' },
    path: { type: 'string' },
    status: { type: 'integer' },
    bytes: { type: 'integer' },
    durationMs: { type: 'integer' },
    ip: { type: 'string' },
    userAgent: { type: 'string' },
    model: { type: 'string' },
    upstreamModel: { type: 'string' },
    inputTokens: { type: 'integer' },
    outputTokens: { type: 'integer' },
    isStream: { type: 'boolean' },
    firstByteMs: { type: 'integer' },
    channelName: { type: 'string' },
    requestId: { type: 'string' },
    accessKeyId: { type: ['integer', 'null'] },
    accessKeyName: { type: 'string' },
    accessKeyMask: { type: 'string' },
    detail: DETAIL_OR_NULL,
  },
};

const ACCESS_KEY_OPTION = {
  type: 'object',
  required: ['id', 'name', 'aggregateId', 'aggregateName'],
  additionalProperties: false,
  properties: {
    id: { type: 'integer' },
    name: { type: 'string' },
    aggregateId: { type: ['integer', 'null'] },
    aggregateName: { type: 'string' },
  },
};

export const ACCESS_LOGS_RESPONSE = {
  type: 'object',
  required: ['data', 'pagination'],
  additionalProperties: false,
  properties: {
    data: { type: 'array', items: ACCESS_LOG_ITEM },
    pagination: PAGINATION,
    meta: {
      type: 'object',
      additionalProperties: false,
      properties: { accessKeys: { type: 'array', items: ACCESS_KEY_OPTION } },
    },
  },
};

export const AUDIT_LOG_ITEM = {
  type: 'object',
  required: [
    'id',
    'createdAt',
    'action',
    'targetType',
    'targetId',
    'targetName',
    'detail',
    'username',
    'ip',
    'userAgent',
    'requestId',
  ],
  additionalProperties: false,
  properties: {
    id: { type: 'integer' },
    createdAt: { type: 'string' },
    action: { type: 'string' },
    targetType: { type: 'string' },
    targetId: { type: ['integer', 'null'] },
    targetName: { type: 'string' },
    detail: DETAIL_OR_NULL,
    username: { type: 'string' },
    ip: { type: 'string' },
    userAgent: { type: 'string' },
    requestId: { type: 'string' },
  },
};

export const AUDIT_LOGS_RESPONSE = {
  type: 'object',
  required: ['data', 'pagination'],
  additionalProperties: false,
  properties: {
    data: { type: 'array', items: AUDIT_LOG_ITEM },
    pagination: PAGINATION,
  },
};

const NULLABLE_INT = { type: ['integer', 'null'] };
const ATTRIBUTION_REQUEST = {
  type: 'object',
  required: [
    'requestId',
    'at',
    'aggregateId',
    'aggregateName',
    'aggregateSlug',
    'clientModel',
    'protocol',
    'endpointType',
    'isStream',
    'accessKeyId',
    'accessKeyName',
    'accessKeyMask',
    'status',
    'errorCategory',
    'durationMs',
    'responseType',
    'inputTokens',
    'outputTokens',
    'cacheReadTokens',
    'cacheWriteTokens',
    'cost',
    'costUnknown',
  ],
  additionalProperties: false,
  properties: {
    requestId: { type: 'string' },
    at: { type: 'string' },
    aggregateId: NULLABLE_INT,
    aggregateName: { type: 'string' },
    aggregateSlug: { type: 'string' },
    clientModel: { type: 'string' },
    protocol: { type: 'string' },
    endpointType: { type: 'string' },
    isStream: { type: 'boolean' },
    accessKeyId: NULLABLE_INT,
    accessKeyName: { type: 'string' },
    accessKeyMask: { type: 'string' },
    status: { type: 'integer' },
    errorCategory: { type: 'string', enum: [...ATTRIBUTION_ERROR_CATEGORIES] },
    durationMs: { type: 'integer', minimum: 0 },
    responseType: { type: 'string' },
    inputTokens: { type: 'integer', minimum: 0 },
    outputTokens: { type: 'integer', minimum: 0 },
    cacheReadTokens: { type: 'integer', minimum: 0 },
    cacheWriteTokens: { type: 'integer', minimum: 0 },
    cost: { type: ['number', 'null'] },
    costUnknown: { type: 'integer', minimum: 0 },
  },
};

const ATTRIBUTION_CANDIDATE = {
  type: 'object',
  required: [
    'index',
    'resourceId',
    'resourceName',
    'resourceSlug',
    'model',
    'upstreamModel',
    'modelType',
    'targetType',
    'mode',
    'priority',
    'weight',
    'attempted',
    'skipReason',
    'attemptIndexes',
  ],
  additionalProperties: false,
  properties: {
    index: { type: 'integer', minimum: 1 },
    resourceId: NULLABLE_INT,
    resourceName: { type: 'string' },
    resourceSlug: { type: 'string' },
    model: { type: 'string' },
    upstreamModel: { type: 'string' },
    modelType: { type: 'string' },
    targetType: { type: 'string' },
    mode: { type: 'string' },
    priority: { type: ['number', 'null'] },
    weight: { type: ['number', 'null'] },
    attempted: { type: 'boolean' },
    skipReason: { type: 'string', enum: [...ATTRIBUTION_SKIP_REASONS, ''] },
    attemptIndexes: { type: 'array', items: { type: 'integer', minimum: 1 } },
  },
};

const ATTRIBUTION_ATTEMPT = {
  type: 'object',
  required: [
    'index',
    'candidateIndex',
    'resourceId',
    'resourceName',
    'resourceSlug',
    'model',
    'upstreamModel',
    'endpointType',
    'protocol',
    'upstreamKeyOrdinal',
    'upstreamKeyId',
    'upstreamKeyName',
    'upstreamKeyPrefix',
    'upstreamStatus',
    'errorCategory',
    'durationMs',
    'retry',
    'failover',
    'result',
    'streamError',
  ],
  additionalProperties: false,
  properties: {
    index: { type: 'integer', minimum: 1 },
    candidateIndex: { type: 'integer', minimum: 1 },
    resourceId: NULLABLE_INT,
    resourceName: { type: 'string' },
    resourceSlug: { type: 'string' },
    model: { type: 'string' },
    upstreamModel: { type: 'string' },
    endpointType: { type: 'string' },
    protocol: { type: 'string' },
    upstreamKeyOrdinal: { type: 'integer', minimum: 0 },
    upstreamKeyId: NULLABLE_INT,
    upstreamKeyName: { type: 'string' },
    upstreamKeyPrefix: { type: 'string' },
    upstreamStatus: { type: 'integer', minimum: 0, maximum: 999 },
    errorCategory: { type: 'string', enum: [...ATTRIBUTION_ERROR_CATEGORIES] },
    durationMs: { type: 'integer', minimum: 0 },
    retry: { type: 'boolean' },
    failover: { type: 'boolean' },
    result: { type: 'string', enum: [...ATTRIBUTION_RESULTS] },
    streamError: { type: 'boolean' },
  },
};

const ATTRIBUTION_FINAL = {
  type: 'object',
  required: [
    'clientStatus',
    'errorCategory',
    'finalCandidateIndex',
    'finalAttemptIndex',
    'finalResourceId',
    'finalResourceName',
    'finalResourceSlug',
    'finalModel',
    'finalUpstreamModel',
    'finalEndpointType',
    'finalUpstreamKeyOrdinal',
    'finalUpstreamKeyId',
    'finalUpstreamKeyName',
    'finalUpstreamKeyPrefix',
    'candidatesTotal',
    'attemptsTotal',
    'retryCount',
    'failoverCount',
    'truncated',
    'streamError',
    'abortStage',
    'responseType',
  ],
  additionalProperties: false,
  properties: {
    clientStatus: { type: 'integer', minimum: 0, maximum: 999 },
    errorCategory: { type: 'string', enum: [...ATTRIBUTION_ERROR_CATEGORIES] },
    finalCandidateIndex: NULLABLE_INT,
    finalAttemptIndex: NULLABLE_INT,
    finalResourceId: NULLABLE_INT,
    finalResourceName: { type: 'string' },
    finalResourceSlug: { type: 'string' },
    finalModel: { type: 'string' },
    finalUpstreamModel: { type: 'string' },
    finalEndpointType: { type: 'string' },
    finalUpstreamKeyOrdinal: { type: 'integer', minimum: 0 },
    finalUpstreamKeyId: NULLABLE_INT,
    finalUpstreamKeyName: { type: 'string' },
    finalUpstreamKeyPrefix: { type: 'string' },
    candidatesTotal: { type: 'integer', minimum: 0 },
    attemptsTotal: { type: 'integer', minimum: 0 },
    retryCount: { type: 'integer', minimum: 0 },
    failoverCount: { type: 'integer', minimum: 0 },
    truncated: { type: 'boolean' },
    streamError: { type: 'boolean' },
    abortStage: { type: 'string' },
    responseType: { type: 'string' },
  },
};

export const ACCESS_LOG_ATTRIBUTION_RESPONSE = {
  type: 'object',
  required: ['data'],
  additionalProperties: false,
  properties: {
    data: {
      type: 'object',
      required: [
        'available',
        'reason',
        'request',
        'candidates',
        'attempts',
        'final',
        'truncated',
        'candidatesTotal',
        'attemptsTotal',
      ],
      additionalProperties: false,
      properties: {
        available: { type: 'boolean' },
        reason: { type: 'string' },
        request: ATTRIBUTION_REQUEST,
        candidates: { type: 'array', items: ATTRIBUTION_CANDIDATE },
        attempts: { type: 'array', items: ATTRIBUTION_ATTEMPT },
        final: { ...ATTRIBUTION_FINAL, type: ['object', 'null'] },
        truncated: { type: 'boolean' },
        candidatesTotal: { type: 'integer', minimum: 0 },
        attemptsTotal: { type: 'integer', minimum: 0 },
      },
    },
  },
};

/** 访问日志汇总（本批新增只读接口）：时间范围枚举与工具入参 schema 同域。 */
export const ACCESS_SUMMARY_RANGES = ['1h', '24h', '7d', '30d'];

export const ACCESS_SUMMARY_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    range: { type: 'string', enum: [...ACCESS_SUMMARY_RANGES] },
  },
};

const SUMMARY_COUNT = { type: 'integer', minimum: 0 };
const NULLABLE_TIMESTAMP = { type: ['integer', 'null'] };

/** 汇总响应：字段与 `summarizeAccessLogs` 返回形状逐字段对应，每一层封闭。 */
export const ACCESS_SUMMARY_RESPONSE = {
  type: 'object',
  required: [
    'range',
    'total',
    'errors',
    'byStatusClass',
    'byKind',
    'byRoute',
    'errorFirstAt',
    'buckets',
    'truncated',
  ],
  additionalProperties: false,
  properties: {
    range: {
      type: 'object',
      required: ['label', 'from', 'to'],
      additionalProperties: false,
      properties: {
        label: { type: 'string', enum: [...ACCESS_SUMMARY_RANGES] },
        from: { type: 'integer' },
        to: { type: 'integer' },
      },
    },
    total: SUMMARY_COUNT,
    errors: SUMMARY_COUNT,
    byStatusClass: {
      type: 'array',
      items: {
        type: 'object',
        required: ['statusClass', 'count'],
        additionalProperties: false,
        properties: {
          statusClass: { type: 'string', enum: ['2xx', '4xx', '5xx', 'other'] },
          count: SUMMARY_COUNT,
        },
      },
    },
    byKind: {
      type: 'array',
      items: {
        type: 'object',
        required: ['kind', 'count', 'errors'],
        additionalProperties: false,
        properties: { kind: { type: 'string' }, count: SUMMARY_COUNT, errors: SUMMARY_COUNT },
      },
    },
    byRoute: {
      type: 'array',
      items: {
        type: 'object',
        required: ['route', 'method', 'count', 'errors', 'lastErrorAt'],
        additionalProperties: false,
        properties: {
          route: { type: 'string' },
          method: { type: 'string' },
          count: SUMMARY_COUNT,
          errors: SUMMARY_COUNT,
          lastErrorAt: NULLABLE_TIMESTAMP,
        },
      },
    },
    errorFirstAt: NULLABLE_TIMESTAMP,
    buckets: {
      type: 'array',
      items: {
        type: 'object',
        required: ['at', 'count', 'errors'],
        additionalProperties: false,
        properties: { at: { type: 'integer' }, count: SUMMARY_COUNT, errors: SUMMARY_COUNT },
      },
    },
    truncated: { type: 'boolean' },
  },
};

/*
 * 首批 AI 能力声明（logs/stats 域）：契约 registry 条目与路由 config 共用同一份
 * 常量（本文件导出，两侧 import），深度相等由等价性测试与启动期校验锁定。
 */
const READ_ONLY_REASON = '只读业务查询：不含凭据与出站地址，出参经白名单投影后开放';

type AiCapability = {
  tool: string;
  description: string;
  risk: 'read';
  inputSchema: Record<string, unknown>;
};
type AiDeclEntry = { ai: AiCapability; aiReason: string };
export const LOGS_AI_DECLS: Record<
  'accessLogAttribution' | 'logsAudit' | 'statsTraffic' | 'accessLogSummary',
  AiDeclEntry
> = {
  accessLogAttribution: {
    ai: {
      tool: 'get_access_attribution',
      description: TOOL_DESCRIPTIONS.get_access_attribution,
      risk: 'read',
      inputSchema: TOOL_INPUT_SCHEMAS.get_access_attribution,
    },
    aiReason: READ_ONLY_REASON,
  },
  logsAudit: {
    ai: {
      tool: 'query_audit_logs',
      description: TOOL_DESCRIPTIONS.query_audit_logs,
      risk: 'read',
      inputSchema: TOOL_INPUT_SCHEMAS.query_audit_logs,
    },
    aiReason: READ_ONLY_REASON,
  },
  statsTraffic: {
    ai: {
      tool: 'get_traffic_stats',
      description: TOOL_DESCRIPTIONS.get_traffic_stats,
      risk: 'read',
      inputSchema: TOOL_INPUT_SCHEMAS.get_traffic_stats,
    },
    aiReason: READ_ONLY_REASON,
  },
  accessLogSummary: {
    ai: {
      tool: 'get_access_summary',
      description: TOOL_DESCRIPTIONS.get_access_summary,
      risk: 'read',
      inputSchema: TOOL_INPUT_SCHEMAS.get_access_summary,
    },
    aiReason: READ_ONLY_REASON,
  },
};
