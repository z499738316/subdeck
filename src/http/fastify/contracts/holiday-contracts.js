/*
 * B3a 节假日契约（纯常量）：日历、远程块、刷新结果与请求体。
 * 不 import Fastify/db/service/环境。
 */

const YEAR_ROW = {
  type: 'object',
  required: [
    'year',
    'source',
    'sourceLabel',
    'status',
    'remoteStatus',
    'remoteSource',
    'remoteActive',
    'remoteCovered',
    'fetchedAt',
    'checkedAt',
    'holidays',
    'workdays',
    'entries',
    'payloadBytes',
    'lastError',
    'lastAttemptAt',
    'nextRetryAt',
    'warnings',
  ],
  additionalProperties: false,
  properties: {
    year: { type: 'integer' },
    source: { type: 'string' },
    sourceLabel: { type: 'string' },
    status: { type: 'string' },
    remoteStatus: { type: 'string' },
    remoteSource: { type: 'string' },
    remoteActive: { type: 'boolean' },
    remoteCovered: { type: 'boolean' },
    fetchedAt: { type: 'string' },
    checkedAt: { type: 'string' },
    holidays: { type: 'integer' },
    workdays: { type: 'integer' },
    entries: { type: 'integer' },
    payloadBytes: { type: 'integer' },
    lastError: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['code', 'host', 'httpStatus', 'at', 'source'],
      properties: {
        code: { type: 'string' },
        host: { type: 'string' },
        httpStatus: { type: 'integer' },
        at: { type: 'string' },
        source: { type: 'string' },
      },
    },
    lastAttemptAt: { type: 'string' },
    nextRetryAt: { type: 'string' },
    warnings: { type: 'array', items: { type: 'string' } },
  },
};

const SOURCE_STATE = {
  type: 'object',
  required: [
    'source',
    'label',
    'hosts',
    'lastAttempt',
    'lastSuccess',
    'lastError',
    'nextRetryAt',
    'consecutiveFailures',
  ],
  additionalProperties: false,
  properties: {
    source: { type: 'string' },
    label: { type: 'string' },
    hosts: { type: 'array', items: { type: 'string' } },
    lastAttempt: { type: 'string' },
    lastSuccess: { type: 'string' },
    lastError: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['code', 'host', 'httpStatus', 'at', 'year'],
      properties: {
        code: { type: 'string' },
        host: { type: 'string' },
        httpStatus: { type: 'integer' },
        at: { type: 'string' },
        year: { type: 'integer' },
      },
    },
    nextRetryAt: { type: 'string' },
    consecutiveFailures: { type: 'integer' },
  },
};

export const HOLIDAY_REMOTE = {
  type: 'object',
  required: [
    'enabled',
    'refreshHours',
    'lastManualRefreshAt',
    'primary',
    'backup',
    'windowYears',
    'years',
    'effectiveYears',
    'conflictYears',
    'lastAttempt',
    'lastError',
    'nextRefreshAt',
    'sourceStates',
  ],
  additionalProperties: false,
  properties: {
    enabled: { type: 'boolean' },
    refreshHours: { type: 'integer' },
    lastManualRefreshAt: { type: 'string' },
    primary: {
      type: 'object',
      required: ['source', 'label', 'description', 'hosts'],
      additionalProperties: false,
      properties: {
        source: { type: 'string' },
        label: { type: 'string' },
        description: { type: 'string' },
        hosts: { type: 'array', items: { type: 'string' } },
      },
    },
    backup: {
      type: 'object',
      required: ['source', 'label', 'description', 'hosts'],
      additionalProperties: false,
      properties: {
        source: { type: 'string' },
        label: { type: 'string' },
        description: { type: 'string' },
        hosts: { type: 'array', items: { type: 'string' } },
      },
    },
    windowYears: { type: 'array', items: { type: 'integer' } },
    years: { type: 'array', items: YEAR_ROW },
    effectiveYears: { type: 'array', items: { type: 'integer' } },
    conflictYears: { type: 'array', items: { type: 'integer' } },
    lastAttempt: { type: 'string' },
    lastError: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['code', 'host', 'httpStatus', 'at', 'source', 'year'],
      properties: {
        code: { type: 'string' },
        host: { type: 'string' },
        httpStatus: { type: 'integer' },
        at: { type: 'string' },
        source: { type: 'string' },
        year: { type: 'integer' },
      },
    },
    nextRefreshAt: { type: 'string' },
    sourceStates: { type: 'array', items: SOURCE_STATE },
  },
};

export const HOLIDAY_CALENDAR = {
  type: 'object',
  required: ['builtin', 'overrides', 'remote', 'json', 'warnings'],
  additionalProperties: false,
  properties: {
    builtin: {
      type: 'object',
      required: ['version', 'source', 'years', 'yearsText'],
      additionalProperties: false,
      properties: {
        version: { type: 'string' },
        source: { type: 'string' },
        years: { type: 'array', items: { type: 'integer' } },
        yearsText: { type: 'string' },
      },
    },
    overrides: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['version', 'source', 'years', 'yearsText'],
      properties: {
        version: { type: 'string' },
        source: { type: 'string' },
        years: { type: 'array', items: { type: 'integer' } },
        yearsText: { type: 'string' },
      },
    },
    remote: HOLIDAY_REMOTE,
    json: { type: 'string' },
    warnings: { type: 'array', items: { type: 'string' } },
  },
};

export const HOLIDAY_CALENDAR_RESPONSE = {
  type: 'object',
  required: ['data'],
  additionalProperties: false,
  properties: { data: HOLIDAY_CALENDAR },
};

// json 的类型/缺失由路由按业务码 invalid_holidays 校验（保持 422 invalid_holidays）。
export const HOLIDAY_SAVE_REQUEST = {
  type: 'object',
  additionalProperties: false,
  properties: { json: {} },
};

const REFRESH_RESULT = {
  type: 'object',
  required: [
    'year',
    'status',
    'source',
    'code',
    'host',
    'httpStatus',
    'durationMs',
    'bytes',
    'entries',
    'primaryError',
  ],
  additionalProperties: false,
  properties: {
    year: { type: 'integer' },
    status: { type: 'string' },
    source: { type: 'string' },
    code: { type: 'string' },
    host: { type: 'string' },
    httpStatus: { type: 'integer' },
    durationMs: { type: 'integer' },
    bytes: { type: 'integer' },
    entries: { type: 'integer' },
    primaryError: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['code', 'host', 'httpStatus'],
      properties: {
        code: { type: 'string' },
        host: { type: 'string' },
        httpStatus: { type: 'integer' },
      },
    },
  },
};

export const HOLIDAY_REFRESH_RESPONSE = {
  type: 'object',
  required: ['data'],
  additionalProperties: false,
  properties: {
    data: {
      type: 'object',
      required: ['years', 'results', 'conflictYears', 'remote'],
      additionalProperties: false,
      properties: {
        years: { type: 'array', items: { type: 'integer' } },
        results: { type: 'array', items: REFRESH_RESULT },
        conflictYears: { type: 'array', items: { type: 'integer' } },
        remote: HOLIDAY_REMOTE,
      },
    },
  },
};

// 类型/范围由服务严格校验（invalid_holiday_source → 422），schema 只拒绝未知字段。
export const HOLIDAY_SOURCE_REQUEST = {
  type: 'object',
  additionalProperties: false,
  properties: { enabled: {}, refreshHours: {} },
};

export const HOLIDAY_SOURCE_RESPONSE = {
  type: 'object',
  required: ['data'],
  additionalProperties: false,
  properties: {
    data: {
      type: 'object',
      required: ['remote'],
      additionalProperties: false,
      properties: { remote: HOLIDAY_REMOTE },
    },
  },
};

// 年份由路由严格校验（invalid_holiday_year → 422），schema 只拒绝未知字段。
export const HOLIDAY_REFRESH_REQUEST = {
  type: 'object',
  additionalProperties: false,
  properties: { year: {} },
};

export const EMPTY_BODY = {
  type: 'object',
  additionalProperties: false,
  properties: {},
};
