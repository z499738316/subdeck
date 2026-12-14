/*
 * 3.0-B3a 公共契约片段：分页、公开地址与通用对象。
 * 纯常量，不 import Fastify/db/service/环境。
 */

export const PAGINATION = {
  type: 'object',
  required: ['page', 'pageSize', 'total', 'totalPages', 'hasMore'],
  additionalProperties: false,
  properties: {
    page: { type: 'integer' },
    pageSize: { type: 'integer' },
    total: { type: 'integer' },
    totalPages: { type: 'integer' },
    hasMore: { type: 'boolean' },
  },
};

/** B3b 列表通用查询参数：page 1–1,000,000、pageSize 1–200。 */
export const PAGINATION_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    page: { type: 'integer', minimum: 1, maximum: 1_000_000 },
    pageSize: { type: 'integer', minimum: 1, maximum: 200 },
  },
};

export const PUBLIC_BASE_VIEW = {
  type: 'object',
  required: ['baseUrl', 'urlSource', 'publicUrlAvailable', 'warning', 'configuredInvalid'],
  additionalProperties: false,
  properties: {
    baseUrl: { type: 'string' },
    urlSource: { type: 'string', enum: ['configured', 'request', 'relative'] },
    publicUrlAvailable: { type: 'boolean' },
    warning: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['code', 'message'],
      properties: {
        code: { type: 'string' },
        message: { type: 'string' },
      },
    },
    configuredInvalid: { type: 'boolean' },
  },
};
