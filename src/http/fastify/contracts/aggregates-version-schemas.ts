/* B3b aggregates 版本/预算/链接响应 schema（纯常量）。 */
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
type Schema = Record<string, unknown>;

const anyObject = {};
const nullableInt = { type: ['integer', 'null'] };
const PAGINATION = obj(
  { page: int(), pageSize: int(), total: int(), totalPages: int(), hasMore: bool() },
  ['page', 'pageSize', 'total', 'totalPages', 'hasMore'],
);

const VERSION_META = obj({
  id: int(),
  versionNo: int(),
  createdAt: str(),
  actor: str(),
  source: str(),
  sourceLabel: str(),
  contentBytes: int({ minimum: 0 }),
  contentHash: str(),
  summary: anyObject,
  restoredFromVersionNo: nullableInt,
  isCurrent: bool(),
});
const VERSION_LIST_RESPONSE = obj(
  {
    data: arr(VERSION_META),
    pagination: PAGINATION,
    meta: obj(
      {
        currentVersionId: nullableInt,
        currentVersionNo: nullableInt,
        retention: obj({ count: int(), days: int() }, ['count', 'days']),
        note: str(),
      },
      ['currentVersionId', 'currentVersionNo', 'retention', 'note'],
    ),
  },
  ['data', 'pagination', 'meta'],
);
const DIFF_VERSION = {
  type: ['object', 'null'],
  additionalProperties: false,
  required: [
    'id',
    'versionNo',
    'createdAt',
    'actor',
    'source',
    'sourceLabel',
    'contentBytes',
    'contentHash',
  ],
  properties: {
    id: int(),
    versionNo: int(),
    createdAt: str(),
    actor: str(),
    source: str(),
    sourceLabel: str(),
    contentBytes: int({ minimum: 0 }),
    contentHash: str(),
  },
};
const RESTORE_VERSION = {
  type: ['object', 'null'],
  additionalProperties: false,
  required: [
    'id',
    'versionNo',
    'createdAt',
    'actor',
    'source',
    'sourceLabel',
    'contentBytes',
    'contentHash',
    'summary',
    'restoredFromVersionNo',
    'isCurrent',
  ],
  properties: {
    id: int(),
    versionNo: int(),
    createdAt: str(),
    actor: str(),
    source: str(),
    sourceLabel: str(),
    contentBytes: int({ minimum: 0 }),
    contentHash: str(),
    summary: anyObject,
    restoredFromVersionNo: nullableInt,
    isCurrent: bool(),
  },
};
const BUDGET_VALUE = {
  type: ['object', 'null'],
  additionalProperties: false,
  properties: {
    enabled: bool(),
    dailyTokens: nullableInt,
    monthlyTokens: nullableInt,
    dailyCost: { type: ['number', 'null'] },
    monthlyCost: { type: ['number', 'null'] },
    softPercent: { type: ['number', 'null'] },
    hardAction: { type: ['string', 'null'] },
  },
};
const VERSION_DETAIL = obj(
  {
    id: int(),
    versionNo: int(),
    createdAt: str(),
    actor: str(),
    source: str(),
    sourceLabel: str(),
    contentBytes: int({ minimum: 0 }),
    contentHash: str(),
    summary: anyObject,
    restoredFromVersionNo: nullableInt,
    isCurrent: bool(),
    contentFormat: str({ enum: ['json', 'yaml'] }),
    content: str(),
    truncated: bool(),
    redaction: bool(),
    note: str(),
  },
  [
    'id',
    'versionNo',
    'createdAt',
    'actor',
    'source',
    'sourceLabel',
    'contentBytes',
    'contentHash',
    'summary',
    'restoredFromVersionNo',
    'isCurrent',
    'contentFormat',
    'content',
    'truncated',
    'redaction',
    'note',
  ],
);
const VERSION_DETAIL_RESPONSE = obj({ data: VERSION_DETAIL }, ['data']);
const DIFF_RESPONSE = obj(
  {
    data: obj(
      {
        identical: bool(),
        from: DIFF_VERSION,
        to: DIFF_VERSION,
        fromText: str(),
        toText: str(),
        summary: anyObject,
        redaction: bool(),
        note: str(),
        truncated: bool(),
      },
      [
        'identical',
        'from',
        'to',
        'fromText',
        'toText',
        'summary',
        'redaction',
        'note',
        'truncated',
      ],
    ),
  },
  ['data'],
);
const PREPARE_LINKS_RESPONSE = obj(
  {
    data: obj(
      {
        created: int({ minimum: 0 }),
        links: arr(
          obj(
            {
              subscriptionId: str(),
              subscriptionName: str(),
              slug: str(),
              publicPath: str(),
              created: bool(),
              hasAccessToken: bool(),
            },
            ['subscriptionName', 'slug', 'publicPath', 'created', 'hasAccessToken'],
          ),
        ),
        warnings: arr(str()),
      },
      ['created', 'links', 'warnings'],
    ),
  },
  ['data'],
);
const LINK_RESPONSE = obj(
  {
    data: obj(
      {
        url: str(),
        publicPath: str(),
        kind: str(),
        format: obj({ id: str(), label: str() }, ['id', 'label']),
        hasAccessToken: bool(),
      },
      ['url', 'publicPath', 'kind', 'hasAccessToken'],
    ),
  },
  ['data'],
);

const BUDGET_RESPONSE = obj(
  {
    data: obj(
      {
        budget: BUDGET_VALUE,
        usage: obj({ day: anyObject, month: anyObject }, ['day', 'month']),
      },
      ['budget', 'usage'],
    ),
  },
  ['data'],
);

export {
  VERSION_META,
  VERSION_LIST_RESPONSE,
  VERSION_DETAIL,
  VERSION_DETAIL_RESPONSE,
  DIFF_VERSION,
  RESTORE_VERSION,
  BUDGET_VALUE,
  DIFF_RESPONSE,
  BUDGET_RESPONSE,
  PREPARE_LINKS_RESPONSE,
  LINK_RESPONSE,
};
