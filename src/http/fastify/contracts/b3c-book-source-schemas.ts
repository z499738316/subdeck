/* 书源体检视图契约（纯常量）。 */
import {
  arr,
  bool,
  int,
  obj,
  str,
  CHECK_RUN_VIEW_REF,
  PAGINATION_REF,
  RATE_LIMIT,
  BOOK_SOURCE_COLLECTION,
  BOOK_SOURCE_PARSE_ERROR,
} from './b3c-view-common.js';
export const BOOK_SOURCE_ITEM = obj(
  {
    hash: str(),
    name: str(),
    group: str(),
    host: str(),
    collections: arr(BOOK_SOURCE_COLLECTION),
    disabled: bool(),
    status: str({ enum: ['pass', 'suspect', 'unknown', 'unchecked', 'disabled'] }),
    statusLabel: str(),
    reasonCode: str(),
    reasonLabel: str(),
    stage: str(),
    probeLevel: str({ enum: ['site', 'site_search'] }),
    httpStatusL1: int({ minimum: 0 }),
    httpStatusL2: int({ minimum: 0 }),
    attemptsL1: int({ minimum: 0 }),
    attemptsL2: int({ minimum: 0 }),
    redirects: int({ minimum: 0 }),
    elapsedMs: int({ minimum: 0 }),
    bodyBytes: int({ minimum: 0 }),
    truncated: bool(),
    checkedAt: str(),
    trigger: str(),
    expired: bool(),
    probeable: bool(),
    singleLimited: bool(),
    singleCheckNextAllowedAt: str(),
  },
  [
    'hash',
    'name',
    'group',
    'host',
    'collections',
    'disabled',
    'status',
    'statusLabel',
    'reasonCode',
    'reasonLabel',
    'stage',
    'probeLevel',
    'httpStatusL1',
    'httpStatusL2',
    'attemptsL1',
    'attemptsL2',
    'redirects',
    'elapsedMs',
    'bodyBytes',
    'truncated',
    'checkedAt',
    'trigger',
    'expired',
    'probeable',
    'singleLimited',
    'singleCheckNextAllowedAt',
  ],
);

const BOOK_SOURCE_LIMITS = obj(
  {
    maxSources: int({ minimum: 1 }),
    maxRequests: int({ minimum: 1 }),
    concurrency: int({ minimum: 1 }),
    hostIntervalMs: int({ minimum: 0 }),
    requestTimeoutMs: int({ minimum: 1 }),
    sourceBudgetMs: int({ minimum: 1 }),
    runBudgetMs: int({ minimum: 1 }),
  },
  [
    'maxSources',
    'maxRequests',
    'concurrency',
    'hostIntervalMs',
    'requestTimeoutMs',
    'sourceBudgetMs',
    'runBudgetMs',
  ],
);
const BOOK_SOURCE_SUMMARY = obj({
  collections: int({ minimum: 0 }),
  enabledCollections: int({ minimum: 0 }),
  sourceTotal: int({ minimum: 0 }),
  probeableTotal: int({ minimum: 0 }),
  disabledSources: int({ minimum: 0 }),
  passed: int({ minimum: 0 }),
  suspect: int({ minimum: 0 }),
  unknown: int({ minimum: 0 }),
  unchecked: int({ minimum: 0 }),
  expired: int({ minimum: 0 }),
  lastCheckedAt: str(),
  parseErrorCount: int({ minimum: 0 }),
  parseErrors: arr(BOOK_SOURCE_PARSE_ERROR),
  scope: obj({ mode: str({ enum: ['all', 'collection'] }), collectionId: int({ minimum: 0 }) }),
  autoEnabled: bool(),
  autoIntervalHours: int({ minimum: 1 }),
  lastRun: { anyOf: [CHECK_RUN_VIEW_REF, { type: 'null' }] },
  lastFinishedRun: { anyOf: [CHECK_RUN_VIEW_REF, { type: 'null' }] },
});

export const BOOK_SOURCE_LIST_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: str({ enum: ['all', 'pass', 'suspect', 'unknown', 'unchecked'] }),
    collectionId: int({ minimum: 0 }),
    q: str({ maxLength: 100 }),
    page: int({ minimum: 1, maximum: 1_000_000 }),
    pageSize: int({ minimum: 1, maximum: 200 }),
  },
};

export const BOOK_SOURCE_LIST_RESPONSE = obj(
  {
    data: arr(BOOK_SOURCE_ITEM),
    pagination: PAGINATION_REF,
    meta: obj(
      {
        summary: BOOK_SOURCE_SUMMARY,
        collections: arr(BOOK_SOURCE_COLLECTION),
        activeRun: { anyOf: [CHECK_RUN_VIEW_REF, { type: 'null' }] },
        rateLimit: RATE_LIMIT,
        limits: BOOK_SOURCE_LIMITS,
      },
      ['summary', 'collections', 'activeRun', 'rateLimit', 'limits'],
    ),
  },
  ['data', 'pagination', 'meta'],
);

export const BOOK_SOURCE_DETAIL_RESPONSE = obj(
  {
    data: obj(
      {
        item: BOOK_SOURCE_ITEM,
        history: arr(
          obj({
            id: int({ minimum: 0 }),
            status: str(),
            statusLabel: str(),
            reasonCode: str(),
            reasonLabel: str(),
            probeLevel: str(),
            elapsedMs: int({ minimum: 0 }),
            checkedAt: str(),
            trigger: str(),
            httpStatusL1: int({ minimum: 0 }),
            httpStatusL2: int({ minimum: 0 }),
          }),
        ),
        singleRateLimit: RATE_LIMIT,
      },
      ['item', 'history', 'singleRateLimit'],
    ),
  },
  ['data'],
);

export const BOOK_SOURCE_HASH_PARAMS = obj({ hash: str({ maxLength: 64 }) }, ['hash']);

const BOOK_SOURCE_SCOPE_QUERY = {
  mode: str({ enum: ['all', 'selected'] }),
  resourceIds: arr(int({ minimum: 1 }), { maxItems: 200 }),
};

export const BOOK_SOURCE_ESTIMATE_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: { ...BOOK_SOURCE_SCOPE_QUERY },
};

export const BOOK_SOURCE_ESTIMATE_RESPONSE = obj(
  {
    data: obj(
      {
        mode: str({ enum: ['all', 'selected'] }),
        resourceIds: arr(int({ minimum: 1 })),
        collections: arr(BOOK_SOURCE_COLLECTION),
        total: int({ minimum: 0 }),
        remaining: int({ minimum: 0 }),
        limitedTo: int({ minimum: 1 }),
        disabledSources: int({ minimum: 0 }),
        parseErrorCount: int({ minimum: 0 }),
        rateLimit: RATE_LIMIT,
        activeRun: { anyOf: [CHECK_RUN_VIEW_REF, { type: 'null' }] },
      },
      [
        'mode',
        'resourceIds',
        'collections',
        'total',
        'remaining',
        'limitedTo',
        'disabledSources',
        'parseErrorCount',
        'rateLimit',
        'activeRun',
      ],
    ),
  },
  ['data'],
);

export const BOOK_SOURCE_AGGREGATE_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...BOOK_SOURCE_SCOPE_QUERY,
    healthFilter: str({ enum: ['all', 'reachable'] }),
  },
};

export const BOOK_SOURCE_AGGREGATE_RESPONSE = obj(
  {
    data: obj(
      {
        healthFilter: str({ enum: ['all', 'reachable'] }),
        stats: obj(
          {
            merged: int({ minimum: 0 }),
            excluded: int({ minimum: 0 }),
            retained: int({ minimum: 0 }),
            unknown: int({ minimum: 0 }),
            unchecked: int({ minimum: 0 }),
            expired: int({ minimum: 0 }),
            resources: int({ minimum: 0 }),
          },
          ['merged', 'excluded', 'retained', 'unknown', 'unchecked', 'expired', 'resources'],
        ),
        warnings: arr(str()),
      },
      ['healthFilter', 'stats', 'warnings'],
    ),
  },
  ['data'],
);

export const BOOK_SOURCE_SINGLE_RESPONSE = obj(
  {
    data: obj(
      {
        check: obj({
          id: int({ minimum: 0 }),
          runId: str(),
          hash: str(),
          name: str(),
          group: str(),
          host: str(),
          l2Host: str(),
          status: str(),
          reasonCode: str(),
          reasonLabel: str(),
          stage: str(),
          probeLevel: str(),
          httpStatusL1: int({ minimum: 0 }),
          httpStatusL2: int({ minimum: 0 }),
          attemptsL1: int({ minimum: 0 }),
          attemptsL2: int({ minimum: 0 }),
          redirects: int({ minimum: 0 }),
          elapsedMs: int({ minimum: 0 }),
          bodyBytes: int({ minimum: 0 }),
          truncated: bool(),
          trigger: str(),
          checkedAt: str(),
        }),
        statusLabel: str(),
      },
      ['check', 'statusLabel'],
    ),
  },
  ['data'],
);
