/*
 * B3a 日志查询契约（纯常量）：access/audit 查询参数与响应包裹。
 * 不 import Fastify/db/service/环境。
 */
import { PAGINATION } from './common-contracts.js';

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
