/* B3b aggregates 契约 registry（纯常量）：17 条路由与响应 schema。 */
import { PAGINATION_QUERY } from './common-contracts.js';
import { KEY_SCHEMAS } from './aggregates-key-schemas.js';
import {
  VERSION_META,
  VERSION_LIST_RESPONSE,
  VERSION_DETAIL_RESPONSE,
  DIFF_RESPONSE,
  RESTORE_VERSION,
  BUDGET_RESPONSE,
  PREPARE_LINKS_RESPONSE,
  LINK_RESPONSE,
} from './aggregates-version-schemas.js';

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
const anyObject = {};
const nullableString = { type: ['string', 'null'] };

const PAGINATION = obj(
  { page: int(), pageSize: int(), total: int(), totalPages: int(), hasMore: bool() },
  ['page', 'pageSize', 'total', 'totalPages', 'hasMore'],
);
const WARNINGS = arr(str());
const ID_PARAMS = obj({ id: str({ pattern: '^[1-9][0-9]{0,11}$' }) }, ['id']);
const VERSION_PARAMS = obj(
  {
    id: str({ pattern: '^[1-9][0-9]{0,11}$' }),
    versionId: str({ pattern: '^[1-9][0-9]{0,11}$' }),
  },
  ['id', 'versionId'],
);
const EMPTY_BODY = obj({});
const EMPTY_QUERY = obj({});

const FORMAT = obj({
  id: str(),
  label: str(),
  ext: str(),
  contentType: str(),
  aggregate: bool(),
  description: str(),
});
const CACHE_INFO = obj({ cachedAt: str(), bytes: int({ minimum: 0 }), lastError: str() });
const CONTENT_CACHE_ITEM = obj({
  formatId: str(),
  bytes: int({ minimum: 0 }),
  cachedAt: str(),
  lastFailedAt: nullableString,
  lastError: str(),
});

const nullable = (schema: Schema): Schema => ({ ...schema, type: [schema.type, 'null'] });
const QUALITY_SUMMARY = obj(
  { format: str(), nodeCount: int({ minimum: 0 }), statsAt: str(), partial: bool() },
  ['format', 'nodeCount', 'statsAt', 'partial'],
);
const QUALITY_POINT = obj(
  {
    format: str(),
    statsAt: str(),
    nodeCount: int({ minimum: 0 }),
    dedupeCount: int({ minimum: 0 }),
    duplicateCount: int({ minimum: 0 }),
    protocolCounts: anyObject,
    regionCounts: anyObject,
    memberSequence: str(),
    partial: bool(),
    repeatCount: int({ minimum: 0 }),
  },
  [
    'format',
    'statsAt',
    'nodeCount',
    'dedupeCount',
    'duplicateCount',
    'protocolCounts',
    'regionCounts',
    'memberSequence',
    'partial',
  ],
);
const QUALITY_FAILURE = obj({ category: str(), at: str() }, ['category', 'at']);
const QUALITY_CHANGE = obj(
  {
    kind: str({ enum: ['first', 'same', 'changed'] }),
    totalDelta: int(),
    percent: { type: ['number', 'null'] },
    previousCount: int({ minimum: 0 }),
    protocolDelta: anyObject,
    regionDelta: anyObject,
  },
  ['kind'],
);
const QUALITY_TREND = arr(obj({ at: str(), nodeCount: int({ minimum: 0 }) }, ['at', 'nodeCount']));
const QUALITY_FORMAT = obj(
  {
    format: str(),
    latest: nullable(QUALITY_POINT),
    failure: nullable(QUALITY_FAILURE),
    change: nullable(QUALITY_CHANGE),
    dropped: bool(),
    seriesChanged: bool(),
    trend: QUALITY_TREND,
  },
  ['format', 'latest', 'failure', 'change', 'dropped', 'seriesChanged', 'trend'],
);
const QUALITY = obj({ latest: nullable(QUALITY_SUMMARY), formats: arr(QUALITY_FORMAT) }, [
  'latest',
]);

const AGGREGATE_VIEW = obj(
  {
    id: int(),
    slug: str(),
    name: str(),
    kind: str({ enum: ['substore', 'rules', 'tvbox', 'ai', 'book_source', 'profile', 'file'] }),
    collection: str(),
    config: anyObject,
    ruleIds: arr(int()),
    rulePolicies: anyObject,
    options: anyObject,
    enabled: bool(),
    hidden: bool(),
    expiresAt: nullableString,
    revision: int(),
    createdAt: str(),
    updatedAt: str(),
    subscriptions: arr(str()),
    publicPath: str(),
    hasAccessToken: bool(),
    keyCount: int({ minimum: 0 }),
    enabledKeyCount: int({ minimum: 0 }),
    stats: anyObject,
    ruleCount: int({ minimum: 0 }),
    cache: CACHE_INFO,
    contentCache: arr(CONTENT_CACHE_ITEM),
    quality: QUALITY,
  },
  [
    'id',
    'slug',
    'name',
    'kind',
    'collection',
    'config',
    'ruleIds',
    'rulePolicies',
    'options',
    'enabled',
    'hidden',
    'expiresAt',
    'revision',
    'createdAt',
    'updatedAt',
    'subscriptions',
    'publicPath',
    'hasAccessToken',
    'keyCount',
    'enabledKeyCount',
    'stats',
    'ruleCount',
  ],
);

const LIST_RESPONSE = obj(
  {
    data: arr(AGGREGATE_VIEW),
    pagination: PAGINATION,
    meta: obj(
      {
        formats: arr(FORMAT),
        stats: obj(
          {
            total: int({ minimum: 0 }),
            enabled: int({ minimum: 0 }),
            protected: int({ minimum: 0 }),
            expired: int({ minimum: 0 }),
            kinds: obj({
              substore: int({ minimum: 0 }),
              rules: int({ minimum: 0 }),
              tvbox: int({ minimum: 0 }),
              ai: int({ minimum: 0 }),
              book_source: int({ minimum: 0 }),
              profile: int({ minimum: 0 }),
              file: int({ minimum: 0 }),
            }),
          },
          ['total', 'enabled', 'protected', 'expired', 'kinds'],
        ),
      },
      ['formats', 'stats'],
    ),
  },
  ['data', 'pagination', 'meta'],
);
const DETAIL_RESPONSE = obj({ data: AGGREGATE_VIEW }, ['data']);
const MUTATION_RESPONSE = obj(
  { data: obj({ aggregate: AGGREGATE_VIEW, warnings: WARNINGS }, ['aggregate', 'warnings']) },
  ['data'],
);
const PREVIEW = obj({
  kind: str({ enum: ['substore', 'rules', 'tvbox', 'ai', 'book_source', 'profile', 'file'] }),
  ruleType: str(),
  content: str(),
  contentType: str(),
  stats: anyObject,
  warnings: WARNINGS,
  skipped: arr(anyObject),
  tokensMasked: bool(),
  multiRepo: bool(),
});
const PREVIEW_RESPONSE = obj({ data: PREVIEW }, ['data']);
const PROFILE_PREVIEW = obj(
  {
    kind: str(),
    content: str(),
    contentType: str(),
    stats: anyObject,
    skipped: arr(anyObject),
    warnings: WARNINGS,
    tokensMasked: bool(),
    linksPrepared: bool(),
  },
  ['kind', 'content', 'contentType', 'stats', 'warnings', 'tokensMasked', 'linksPrepared'],
);
const PROFILE_PREVIEW_RESPONSE = obj({ data: PROFILE_PREVIEW }, ['data']);

const RESTORE_RESPONSE = obj(
  {
    data: obj(
      {
        aggregate: AGGREGATE_VIEW,
        version: RESTORE_VERSION,
        restoredFromVersionNo: int(),
      },
      ['aggregate', 'version', 'restoredFromVersionNo'],
    ),
  },
  ['data'],
);
const STATE_RESPONSE = obj({ data: obj({ aggregate: AGGREGATE_VIEW }, ['aggregate']) }, ['data']);
const DOWNLOAD_RESPONSE = { type: 'string' };
const LIST_QUERY = obj({
  page: int({ minimum: 1, maximum: 1_000_000 }),
  pageSize: int({ minimum: 1, maximum: 200 }),
  kind: str({ enum: ['substore', 'rules', 'tvbox', 'ai', 'book_source', 'profile', 'file'] }),
  enabled: str({ enum: ['all', 'on', 'off'] }),
  q: str({ maxLength: 100 }),
});
const CONFIG_KEYS = {
  // 整包 profile 的成员是 {name,interval} 对象（2.x 数据形态）；顶层 subscriptions 才是字符串。
  subscriptions: arr(anyObject),
  // 订阅聚合的节点骤降通知配置（默认关闭）。
  nodeDrop: anyObject,
  // 订阅聚合的完整配置模板（六客户端 raw 模板 URL；归一化严格校验，见 b3b/aggregates/full-config）。
  fullConfig: anyObject,
  // 旧数据/详情回写时 config 可能带 options（TVBox 等），接受为自由对象。
  options: anyObject,
  ruleType: str(),
  behavior: str(),
  format: str(),
  mode: str(),
  targets: arr(anyObject),
  modelIds: arr(int()),
  strategy: str(),
  failover: bool(),
  modelWeights: anyObject,
  budget: anyObject,
  resourceIds: arr(int()),
  healthFilter: str(),
  rules: arr(anyObject),
  groups: arr(anyObject),
  settings: anyObject,
  final: str(),
  sources: arr(anyObject),
  customResourceIds: arr(int()),
  custom: anyObject,
  version: int(),
};
const CONFIG = {
  type: 'object',
  additionalProperties: false,
  properties: CONFIG_KEYS,
};
const CREATE_BODY = obj(
  {
    name: str({ minLength: 1, maxLength: 80 }),
    kind: str({ enum: ['substore', 'rules', 'tvbox', 'ai', 'book_source', 'profile', 'file'] }),
    slug: str({ maxLength: 56 }),
    enabled: bool(),
    expiresAt: nullableString,
    config: CONFIG,
    accessToken: str({ minLength: 6 }),
    // 2.x 兼容：成员可以是字符串或旧 {name, interval} 对象，由归一化统一解析。
    subscriptions: arr(anyObject),
    ruleIds: arr(int()),
    options: anyObject,
  },
  ['name', 'kind'],
);
const UPDATE_BODY = obj(
  {
    name: str({ minLength: 1, maxLength: 80 }),
    kind: str({ enum: ['substore', 'rules', 'tvbox', 'ai', 'book_source', 'profile', 'file'] }),
    slug: str({ maxLength: 56 }),
    enabled: bool(),
    expiresAt: nullableString,
    config: CONFIG,
    accessToken: nullableString,
    // 2.x 兼容：成员可以是字符串或旧 {name, interval} 对象，由归一化统一解析。
    subscriptions: arr(anyObject),
    ruleIds: arr(int()),
    options: anyObject,
  },
  ['name'],
);
const ENABLED_BODY = obj({ enabled: bool() }, ['enabled']);
const BUDGET_BODY = obj({ budget: anyObject }, ['budget']);
const FULL_CONFIG_CLIENTS = [
  'mihomo',
  'loon',
  'surge',
  'singbox',
  'shadowrocket',
  'quantumultx',
] as const;
const LINK_BODY = obj({
  format: str(),
  full: str({ enum: [...FULL_CONFIG_CLIENTS] }),
  includeUnsupportedProxy: bool(),
  prettyYaml: bool(),
  noFlow: bool(),
});
const DIFF_QUERY = obj({
  from: int({ minimum: 1 }),
  to: int({ minimum: 1 }),
});
const PAGE_QUERY = obj({
  page: int({ minimum: 1, maximum: 1_000_000 }),
  pageSize: int({ minimum: 1, maximum: 200 }),
});

/** 订阅节点测速（015）：失败类别固定枚举；不返回地址/端口/凭据字段（T6）。 */
const SPEEDTEST_FAILURE = str({
  enum: [
    '',
    'blocked',
    'timeout',
    'refused',
    'reset',
    'dns',
    'tls',
    'proxy',
    'auth',
    'target',
    'invalid',
    'aborted',
    'other',
  ],
});
const SPEEDTEST_LAYER = str({ enum: ['tcp', 'tunnel'] });
const SPEEDTEST_RECORD = obj(
  {
    nodeName: str(),
    protocol: str(),
    layer: SPEEDTEST_LAYER,
    latencyMs: nullable(int({ minimum: 0 })),
    ok: bool(),
    failure: SPEEDTEST_FAILURE,
    measuredAt: str(),
  },
  ['nodeName', 'protocol', 'layer', 'latencyMs', 'ok', 'failure', 'measuredAt'],
);
const SPEEDTEST_NODE = obj(
  {
    nodeName: str(),
    protocol: str(),
    tcpOnly: bool(),
    duplicates: int({ minimum: 1 }),
    latest: nullable(SPEEDTEST_RECORD),
    history: arr(SPEEDTEST_RECORD),
  },
  ['nodeName', 'protocol', 'tcpOnly', 'duplicates', 'latest', 'history'],
);
const SPEEDTEST_STATUS = obj(
  {
    running: bool(),
    jobId: nullable(str()),
    done: int({ minimum: 0 }),
    total: int({ minimum: 0 }),
    startedAt: nullable(int()),
  },
  ['running', 'jobId', 'done', 'total', 'startedAt'],
);
const SPEEDTEST_VIEW = obj(
  {
    status: SPEEDTEST_STATUS,
    lastRunSeq: int({ minimum: 0 }),
    lastMeasuredAt: nullableString,
    availability: str({ enum: ['available', 'no_content', 'no_nodes'] }),
    nodes: arr(SPEEDTEST_NODE),
  },
  ['status', 'lastRunSeq', 'lastMeasuredAt', 'availability', 'nodes'],
);
const SPEEDTEST_VIEW_RESPONSE = obj({ data: SPEEDTEST_VIEW }, ['data']);
const SPEEDTEST_TRIGGER_RESPONSE = obj(
  { data: obj({ jobId: str(), total: int({ minimum: 0 }) }, ['jobId', 'total']) },
  ['data'],
);
const SPEEDTEST_RETEST_BODY = obj({ name: str({ maxLength: 200 }) }, ['name']);
const SPEEDTEST_RETEST_RESPONSE = obj({ data: obj({ started: bool() }, ['started']) }, ['data']);
const SPEEDTEST_HISTORY_QUERY = obj({ name: str({ maxLength: 200 }) }, ['name']);
const SPEEDTEST_HISTORY_RESPONSE = obj(
  { data: obj({ nodeName: str(), records: arr(SPEEDTEST_RECORD) }, ['nodeName', 'records']) },
  ['data'],
);

export const SCHEMAS = Object.freeze({
  ...KEY_SCHEMAS,
  AggregateView: AGGREGATE_VIEW,
  AggregateListResponse: LIST_RESPONSE,
  AggregateDetailResponse: DETAIL_RESPONSE,
  AggregateMutationResponse: MUTATION_RESPONSE,
  AggregatePreviewResponse: PREVIEW_RESPONSE,
  AggregateProfilePreviewResponse: PROFILE_PREVIEW_RESPONSE,
  AggregateVersionMeta: VERSION_META,
  AggregateVersionListResponse: VERSION_LIST_RESPONSE,
  AggregateVersionDetailResponse: VERSION_DETAIL_RESPONSE,
  AggregateDiffResponse: DIFF_RESPONSE,
  AggregateRestoreResponse: RESTORE_RESPONSE,
  AggregateStateResponse: STATE_RESPONSE,
  AggregateProfileDownloadResponse: DOWNLOAD_RESPONSE,
  AggregateBudgetResponse: BUDGET_RESPONSE,
  AggregatePrepareLinksResponse: PREPARE_LINKS_RESPONSE,
  AggregateLinkResponse: LINK_RESPONSE,
  AggregateCreate: CREATE_BODY,
  AggregateUpdate: UPDATE_BODY,
  AggregateEnabledUpdate: ENABLED_BODY,
  AggregateBudgetUpdate: BUDGET_BODY,
  AggregateLinkRequest: LINK_BODY,
  AggregateListQuery: LIST_QUERY,
  AggregatePageQuery: PAGE_QUERY,
  AggregateDiffQuery: DIFF_QUERY,
  AggregateEmptyQuery: EMPTY_QUERY,
  AggregateEmptyBody: EMPTY_BODY,
  AggregateSpeedtestViewResponse: SPEEDTEST_VIEW_RESPONSE,
  AggregateSpeedtestTriggerResponse: SPEEDTEST_TRIGGER_RESPONSE,
  AggregateSpeedtestRetestBody: SPEEDTEST_RETEST_BODY,
  AggregateSpeedtestRetestResponse: SPEEDTEST_RETEST_RESPONSE,
  AggregateSpeedtestHistoryQuery: SPEEDTEST_HISTORY_QUERY,
  AggregateSpeedtestHistoryResponse: SPEEDTEST_HISTORY_RESPONSE,
  AggregateIdParams: ID_PARAMS,
  AggregateVersionParams: VERSION_PARAMS,
  AggregatePaginationQuery: PAGINATION_QUERY,
});
