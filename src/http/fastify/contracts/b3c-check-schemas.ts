/* B3c check-runs 契约（纯常量）：请求/查询/统一作业视图。 */
import { PAGINATION } from './common-contracts.js';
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
const nullable = (schema: Schema): Schema => ({ ...schema, type: [schema.type, 'null'] });

export const CHECK_RUN_STATUS = ['queued', 'running', 'finished', 'failed', 'cancelled'];
export const CHECK_RUN_TYPE = ['subscription', 'book-source', 'tvbox'];

export const CHECK_RUN_ID_PARAMS = obj({ id: str({ maxLength: 64 }) }, ['id']);

export const CHECK_RUN_PROGRESS = obj(
  {
    total: int({ minimum: 0 }),
    checked: int({ minimum: 0 }),
    remaining: int({ minimum: 0 }),
    percent: int({ minimum: 0, maximum: 100 }),
  },
  ['total', 'checked', 'remaining', 'percent'],
);

export const CHECK_RUN_SCOPE = obj({
  mode: str({ enum: ['all', 'selected'] }),
  subscriptionIds: arr(str({ maxLength: 64 }), { maxItems: 500 }),
  resourceIds: arr(int({ minimum: 1 }), { maxItems: 500 }),
  sampleChannels: bool(),
});

export const CHECK_RUN_ERROR = {
  type: ['object', 'null'],
  additionalProperties: false,
  required: ['code', 'message'],
  properties: {
    code: str({ enum: ['check_run_timeout', 'check_run_interrupted', 'internal_error'] }),
    message: str({ maxLength: 200 }),
  },
};

const RUN_DETAIL_OBJECT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    subscriptionId: str({ maxLength: 64 }),
    name: str(),
    displayName: str(),
    status: str(),
    errorKind: str(),
    errorCode: str(),
    reason: str(),
    id: int(),
  },
};

const CHECK_RUN_SUMMARY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: int({ minimum: 0 }),
    failed: int({ minimum: 0 }),
    incomplete: int({ minimum: 0 }),
    skippedRecent: int({ minimum: 0 }),
    items: arr(RUN_DETAIL_OBJECT),
    passed: int({ minimum: 0 }),
    suspect: int({ minimum: 0 }),
    unknown: int({ minimum: 0 }),
    notStarted: int({ minimum: 0 }),
    cancelled: int({ minimum: 0 }),
    timedOut: int({ minimum: 0 }),
    interrupted: int({ minimum: 0 }),
    requestCount: int({ minimum: 0 }),
    durationMs: int({ minimum: 0 }),
    skippedResources: arr(RUN_DETAIL_OBJECT),
    sampleChannels: bool(),
    liveLists: int({ minimum: 0 }),
    channels: int({ minimum: 0 }),
    badLines: int({ minimum: 0 }),
    parseErrors: arr(RUN_DETAIL_OBJECT),
  },
};

export const CHECK_RUN_VIEW = obj(
  {
    id: str({ minLength: 1, maxLength: 64 }),
    type: str({ enum: CHECK_RUN_TYPE }),
    status: str({ enum: CHECK_RUN_STATUS }),
    scope: CHECK_RUN_SCOPE,
    createdAt: str(),
    startedAt: nullable(str()),
    finishedAt: nullable(str()),
    cancelledAt: nullable(str()),
    progress: CHECK_RUN_PROGRESS,
    partial: bool(),
    summary: CHECK_RUN_SUMMARY,
    error: CHECK_RUN_ERROR,
  },
  [
    'id',
    'type',
    'status',
    'scope',
    'createdAt',
    'startedAt',
    'finishedAt',
    'cancelledAt',
    'progress',
    'partial',
    'summary',
    'error',
  ],
);

export const CHECK_RUN_RESPONSE = obj({ data: CHECK_RUN_VIEW }, ['data']);
export const CHECK_RUN_LIST_RESPONSE = obj(
  {
    data: arr(CHECK_RUN_VIEW),
    pagination: PAGINATION,
  },
  ['data', 'pagination'],
);

export const CHECK_RUN_CREATE_REQUEST = obj(
  {
    type: str({ enum: CHECK_RUN_TYPE }),
    scope: obj({
      mode: str({ enum: ['all', 'selected'] }),
      subscriptionIds: arr(str({ maxLength: 64 }), { maxItems: 500 }),
      resourceIds: arr(int({ minimum: 1 }), { maxItems: 200 }),
      sampleChannels: bool(),
    }),
  },
  ['type'],
);

export const CHECK_RUN_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    type: str({ enum: CHECK_RUN_TYPE }),
    status: str({ enum: ['all', ...CHECK_RUN_STATUS] }),
    page: int({ minimum: 1, maximum: 1_000_000 }),
    pageSize: int({ minimum: 1, maximum: 200 }),
  },
};

export const CHECK_RUN_EXPORT_QUERY = obj(
  {
    format: str({ enum: ['csv'] }),
    status: str({ enum: ['all', 'pass', 'suspect', 'unknown'] }),
  },
  ['format'],
);

export const EMPTY_QUERY = { type: 'object', additionalProperties: false, properties: {} };
export const EMPTY_BODY = { type: 'object', additionalProperties: false, properties: {} };
