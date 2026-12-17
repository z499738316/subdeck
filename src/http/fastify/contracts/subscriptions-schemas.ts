/*
 * B3b subscriptions JSON Schema（纯常量，不 import Fastify/db/service/环境）。
 * 成功响应对象全部 additionalProperties:false；列表统一 {data,pagination}。
 */

type Schema = Record<string, unknown>;
type ObjectSchema = {
  type: 'object';
  additionalProperties: false;
  required?: string[];
  properties: Schema;
};

const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const bool = (extra: Schema = {}): Schema => ({ type: 'boolean', ...extra });
const arr = (items: Schema, extra: Schema = {}): Schema => ({ type: 'array', items, ...extra });
const obj = (properties: Schema, required: string[] = []): ObjectSchema => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});

export const PAGINATION = obj(
  {
    page: int(),
    pageSize: int(),
    total: int(),
    totalPages: int(),
    hasMore: bool(),
  },
  ['page', 'pageSize', 'total', 'totalPages', 'hasMore'],
);

const TEXT = (max: number): Schema => str({ maxLength: max });
const TAG_LIST = arr(str({ maxLength: 200 }), { maxItems: 100 });
const PROCESS_LIST = arr({}, { maxItems: 200 });

/** 订阅名称：1–128，不含 / 与 C0/DEL 控制字符。 */
const NAME_PATTERN = '^[^/\\u0000-\\u001f\\u007f]+$';

// 上限放宽到 4096，让 129+ 由业务层统一返回「访问密钥需为 16–128 个字符」；16–128 精确边界由 handlers 校验。
const TOKEN_FIELD = str({ maxLength: 4096 });

const CREATE_FIELDS = {
  name: str({ minLength: 1, maxLength: 128, pattern: NAME_PATTERN }),
  displayName: TEXT(200),
  remark: TEXT(2000),
  source: { type: 'string', enum: ['local', 'remote'] },
  url: TEXT(65536),
  content: TEXT(4 * 1024 * 1024),
  ua: TEXT(2000),
  subUserinfo: TEXT(4000),
  noCache: bool(),
  noFlow: bool(),
  mergeSources: { type: 'string', enum: ['', 'localFirst', 'remoteFirst'] },
  tag: TAG_LIST,
  process: PROCESS_LIST,
  accessToken: TOKEN_FIELD,
  clearAccessToken: bool(),
};

export const SUBSCRIPTION_CREATE = obj(CREATE_FIELDS, ['name']);

const UPDATE_FIELDS = { ...CREATE_FIELDS };
export const SUBSCRIPTION_UPDATE = obj(UPDATE_FIELDS);

export const SUBSCRIPTION_PREVIEW_REQUEST = obj(CREATE_FIELDS, ['name']);

export const SUBSCRIPTION_ENABLED_UPDATE = obj({ enabled: bool() }, ['enabled']);

export const SUBSCRIPTION_LINK_REQUEST = obj({
  target: TEXT(64),
  includeUnsupportedProxy: bool(),
  prettyYaml: bool(),
  noFlow: bool(),
});

export const SUBSCRIPTION_ID_PARAMS = obj({ id: str({ minLength: 1, maxLength: 128 }) }, ['id']);

export const SUBSCRIPTION_LIST_QUERY = obj({
  page: int({ minimum: 1, maximum: 1_000_000 }),
  pageSize: int({ minimum: 1, maximum: 200 }),
  q: str({ maxLength: 100 }),
});

export const LINK_VIEW = obj({ id: int(), slug: str(), name: str(), publicPath: str() }, [
  'id',
  'slug',
  'name',
  'publicPath',
]);
const LINK_FIELD = {
  type: ['object', 'null'],
  additionalProperties: false,
  required: ['id', 'slug', 'name', 'publicPath'],
  properties: LINK_VIEW.properties,
};

export const SUBSCRIPTION_SUMMARY = obj(
  {
    id: str(),
    name: str(),
    displayName: str(),
    remark: str(),
    source: str({ enum: ['local', 'remote'] }),
    host: str(),
    tag: TAG_LIST,
    noCache: bool(),
    noFlow: bool(),
    mergeSources: str(),
    processCount: int({ minimum: 0 }),
    enabled: bool(),
    link: LINK_FIELD,
    hasAccessToken: bool(),
  },
  [
    'id',
    'name',
    'displayName',
    'remark',
    'source',
    'host',
    'tag',
    'noCache',
    'noFlow',
    'mergeSources',
    'processCount',
    'enabled',
    'link',
    'hasAccessToken',
  ],
);

export const SUBSCRIPTION_DETAIL = obj(
  {
    ...SUBSCRIPTION_SUMMARY.properties,
    url: str(),
    content: str(),
    ua: str(),
    subUserinfo: str(),
    process: PROCESS_LIST,
  },
  [...(SUBSCRIPTION_SUMMARY.required ?? []), 'url', 'content', 'ua', 'subUserinfo', 'process'],
);

export const COLLECTION_SUMMARY = obj(
  { name: str(), displayName: str(), remark: str(), subscriptions: arr(str()) },
  ['name', 'displayName', 'remark', 'subscriptions'],
);

export const SUBSCRIPTION_OVERVIEW = obj(
  {
    configured: bool(),
    reachable: bool(),
    collections: arr(COLLECTION_SUMMARY),
    subscriptions: arr(SUBSCRIPTION_SUMMARY),
    error: str(),
  },
  ['configured', 'reachable', 'collections', 'subscriptions', 'error'],
);

export const SUBSCRIPTION_LIST_RESPONSE = obj(
  { data: arr(SUBSCRIPTION_SUMMARY), pagination: PAGINATION },
  ['data', 'pagination'],
);
export const SUBSCRIPTION_OVERVIEW_RESPONSE = obj({ data: SUBSCRIPTION_OVERVIEW }, ['data']);
export const SUBSCRIPTION_DETAIL_RESPONSE = obj({ data: SUBSCRIPTION_DETAIL }, ['data']);
export const SUBSCRIPTION_MUTATION_RESPONSE = obj(
  {
    data: obj({ subscription: SUBSCRIPTION_SUMMARY, warnings: arr(str()) }, ['subscription']),
  },
  ['data'],
);
export const SUBSCRIPTION_PREVIEW_RESPONSE = obj(
  {
    data: obj({ originalCount: int({ minimum: 0 }), processedCount: int({ minimum: 0 }) }, [
      'originalCount',
      'processedCount',
    ]),
  },
  ['data'],
);
export const SUBSCRIPTION_LINK_RESPONSE = obj(
  {
    data: obj(
      {
        url: str(),
        hasAccessToken: bool(),
        link: LINK_FIELD,
        format: obj({ id: str(), label: str() }, ['id', 'label']),
      },
      ['url', 'hasAccessToken', 'link', 'format'],
    ),
  },
  ['data'],
);

export const SCHEMAS = Object.freeze({
  SubscriptionCreate: SUBSCRIPTION_CREATE,
  SubscriptionUpdate: SUBSCRIPTION_UPDATE,
  SubscriptionPreviewRequest: SUBSCRIPTION_PREVIEW_REQUEST,
  SubscriptionEnabledUpdate: SUBSCRIPTION_ENABLED_UPDATE,
  SubscriptionLinkRequest: SUBSCRIPTION_LINK_REQUEST,
  SubscriptionIdParams: SUBSCRIPTION_ID_PARAMS,
  SubscriptionListQuery: SUBSCRIPTION_LIST_QUERY,
  SubscriptionSummary: SUBSCRIPTION_SUMMARY,
  SubscriptionDetail: SUBSCRIPTION_DETAIL,
  SubscriptionOverview: SUBSCRIPTION_OVERVIEW,
  SubscriptionListResponse: SUBSCRIPTION_LIST_RESPONSE,
  SubscriptionOverviewResponse: SUBSCRIPTION_OVERVIEW_RESPONSE,
  SubscriptionDetailResponse: SUBSCRIPTION_DETAIL_RESPONSE,
  SubscriptionMutationResponse: SUBSCRIPTION_MUTATION_RESPONSE,
  SubscriptionPreviewResponse: SUBSCRIPTION_PREVIEW_RESPONSE,
  SubscriptionLinkResponse: SUBSCRIPTION_LINK_RESPONSE,
});
