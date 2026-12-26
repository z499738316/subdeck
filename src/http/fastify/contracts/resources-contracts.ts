/* B3b resources 响应 schema 与路由 registry（纯常量）。 */
import {
  AVAILABILITY_QUERY,
  IMPORT_REQUEST,
  PAGINATION_QUERY,
  RESOURCE_AI,
  RESOURCE_CREATE,
  RESOURCE_ID_PARAMS,
  RESOURCE_KEY_PARAMS,
  RESOURCE_STATS,
  RESOURCE_SUMMARY,
  RESOURCE_UPDATE,
  RESOURCE_VERSION_PARAMS,
  RESOURCE_VIEW,
  RESOURCES_LIST_QUERY,
  RESOURCE_VALIDATION_QUERY,
  RESOURCE_RULES_AUDIT_QUERY,
  RULE_FORMAT_PREVIEW_QUERY,
  TVBOX_TEMPLATES,
  UPSTREAM_KEY_CREATE,
  UPSTREAM_KEY_ORDER,
  UPSTREAM_KEY_TEST,
  UPSTREAM_KEY_UPDATE,
  VERSION_DIFF_QUERY,
} from './resources-schemas.js';

import {
  REVEAL_RESPONSE,
  UPSTREAM_KEY,
  UPSTREAM_KEY_LIST_RESPONSE,
  UPSTREAM_KEY_RESPONSE,
  UPSTREAM_KEY_TEST_RESPONSE,
} from './resources-ai-schemas.js';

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
const dataOf = (data: Schema, required: string[] = ['data']): Schema => obj({ data }, required);

const PAGINATION = {
  type: 'object',
  additionalProperties: false,
  required: ['page', 'pageSize', 'total', 'totalPages', 'hasMore'],
  properties: {
    page: int(),
    pageSize: int(),
    total: int(),
    totalPages: int(),
    hasMore: bool(),
  },
};

const WARNINGS = arr(str());
const RESOURCE_MUTATION = dataOf(
  obj({ resource: RESOURCE_VIEW, warnings: WARNINGS }, ['resource', 'warnings']),
);
const RESOURCE_DETAIL = dataOf(RESOURCE_VIEW);
const RESOURCE_GROUP_STATS = obj(
  {
    total: int({ minimum: 0 }),
    enabled: int({ minimum: 0 }),
    disabled: int({ minimum: 0 }),
    thirdParty: int({ minimum: 0 }),
  },
  ['total', 'enabled', 'disabled', 'thirdParty'],
);

const RESOURCE_LIST_META = obj(
  {
    stats: obj(
      {
        total: int({ minimum: 0 }),
        enabled: int({ minimum: 0 }),
        disabled: int({ minimum: 0 }),
        thirdParty: int({ minimum: 0 }),
        kinds: obj({
          rules: int({ minimum: 0 }),
          tvbox_json: int({ minimum: 0 }),
          legado_book_source: int({ minimum: 0 }),
          opml: int({ minimum: 0 }),
          raw: int({ minimum: 0 }),
          ai_model: int({ minimum: 0 }),
        }),
        ruleTypes: obj({
          proxy: int({ minimum: 0 }),
          replace: int({ minimum: 0 }),
          toc: int({ minimum: 0 }),
        }),
        byKind: obj({
          rules: RESOURCE_GROUP_STATS,
          tvbox_json: RESOURCE_GROUP_STATS,
          legado_book_source: RESOURCE_GROUP_STATS,
          opml: RESOURCE_GROUP_STATS,
          raw: RESOURCE_GROUP_STATS,
          ai_model: RESOURCE_GROUP_STATS,
        }),
        byRuleType: obj({
          proxy: RESOURCE_GROUP_STATS,
          replace: RESOURCE_GROUP_STATS,
          toc: RESOURCE_GROUP_STATS,
        }),
        aiTypes: obj({
          chat: int({ minimum: 0 }),
          embedding: int({ minimum: 0 }),
          rerank: int({ minimum: 0 }),
          tts: int({ minimum: 0 }),
          asr: int({ minimum: 0 }),
          image: int({ minimum: 0 }),
          video: int({ minimum: 0 }),
          moderation: int({ minimum: 0 }),
        }),
        aiEnabled: obj({
          all: int({ minimum: 0 }),
          on: int({ minimum: 0 }),
          off: int({ minimum: 0 }),
        }),
        aiModels: int({ minimum: 0 }),
        aiEndpoints: int({ minimum: 0 }),
      },
      [
        'total',
        'enabled',
        'disabled',
        'thirdParty',
        'kinds',
        'ruleTypes',
        'byKind',
        'byRuleType',
        'aiTypes',
        'aiEnabled',
        'aiModels',
        'aiEndpoints',
      ],
    ),
  },
  ['stats'],
);
const RESOURCE_LIST = obj(
  { data: arr(RESOURCE_SUMMARY), pagination: PAGINATION, meta: RESOURCE_LIST_META },
  ['data', 'pagination'],
);

const VALIDATION_ISSUE = obj({ level: str({ enum: ['error', 'warning'] }), message: str() }, [
  'level',
  'message',
]);
const VALIDATION_ITEM = obj({
  id: int(),
  name: str(),
  slug: str(),
  kind: str(),
  ruleType: str(),
  enabled: bool(),
  errors: int({ minimum: 0 }),
  warnings: int({ minimum: 0 }),
  issues: arr(VALIDATION_ISSUE),
});
const VALIDATION_RESPONSE = obj(
  {
    data: arr(VALIDATION_ITEM),
    pagination: PAGINATION,
    meta: obj(
      {
        summary: obj({
          resources: int({ minimum: 0 }),
          clean: int({ minimum: 0 }),
          withIssues: int({ minimum: 0 }),
          errors: int({ minimum: 0 }),
          warnings: int({ minimum: 0 }),
        }),
      },
      ['summary'],
    ),
  },
  ['data', 'pagination', 'meta'],
);

// 批次 6（01 §4.1 #1）：规则审计响应——只含统计、分布与问题位置；
// 不含规则原文/规则 payload、slug（公开路径）、来源地址与资源内容。
const RULES_AUDIT_RESOURCE = obj(
  {
    id: int({ minimum: 1 }),
    name: str({ maxLength: 200 }),
    kind: str({ maxLength: 40 }),
    ruleType: str({ maxLength: 20 }),
    enabled: bool(),
    revision: int({ minimum: 0 }),
    updatedAt: str({ maxLength: 40 }),
  },
  ['id', 'name', 'kind', 'ruleType', 'enabled', 'revision', 'updatedAt'],
);
const RULES_AUDIT_STATS = obj(
  {
    lines: int({ minimum: 0 }),
    entries: int({ minimum: 0 }),
    comments: int({ minimum: 0 }),
    blank: int({ minimum: 0 }),
    uniqueEntries: int({ minimum: 0 }),
    duplicateLines: int({ minimum: 0 }),
    conflictCount: int({ minimum: 0 }),
    malformedCount: int({ minimum: 0 }),
    duplicateGroupsTruncated: bool(),
    conflictsTruncated: bool(),
    malformedTruncated: bool(),
  },
  [
    'lines',
    'entries',
    'comments',
    'blank',
    'uniqueEntries',
    'duplicateLines',
    'conflictCount',
    'malformedCount',
    'duplicateGroupsTruncated',
    'conflictsTruncated',
    'malformedTruncated',
  ],
);
const RULES_AUDIT_COUNT = obj({ name: str({ maxLength: 200 }), count: int({ minimum: 0 }) }, [
  'name',
  'count',
]);
const RULES_AUDIT_DUPLICATE = obj(
  {
    type: str({ maxLength: 40 }),
    policy: str({ maxLength: 200 }),
    count: int({ minimum: 0 }),
    lines: arr(int({ minimum: 0 })),
  },
  ['type', 'policy', 'count', 'lines'],
);
const RULES_AUDIT_CONFLICT_POLICY = obj(
  { policy: str({ maxLength: 200 }), lines: arr(int({ minimum: 0 })) },
  ['policy', 'lines'],
);
const RULES_AUDIT_CONFLICT = obj(
  { type: str({ maxLength: 40 }), policies: arr(RULES_AUDIT_CONFLICT_POLICY) },
  ['type', 'policies'],
);
const RULES_AUDIT_RESULT = obj(
  {
    found: bool(),
    reason: str({ maxLength: 40 }),
    resource: { ...RULES_AUDIT_RESOURCE, type: ['object', 'null'] },
    stats: { ...RULES_AUDIT_STATS, type: ['object', 'null'] },
    typeCounts: arr(RULES_AUDIT_COUNT),
    policyCounts: arr(RULES_AUDIT_COUNT),
    duplicates: arr(RULES_AUDIT_DUPLICATE),
    conflicts: arr(RULES_AUDIT_CONFLICT),
    malformedLines: arr(int({ minimum: 0 })),
  },
  [
    'found',
    'reason',
    'resource',
    'stats',
    'typeCounts',
    'policyCounts',
    'duplicates',
    'conflicts',
    'malformedLines',
  ],
);
const RULES_AUDIT_RESPONSE = dataOf(RULES_AUDIT_RESULT);

const IMPORT_PREVIEW = obj({
  kind: str(),
  ruleType: str(),
  bytes: int({ minimum: 0 }),
  finalUrl: str(),
  suggestedName: str(),
  content: str(),
  warnings: WARNINGS,
  stats: RESOURCE_STATS,
  decodedKind: str(),
  format: str(),
});
const IMPORT_RESPONSE = dataOf(IMPORT_PREVIEW);

const SKIPPED_ITEM = obj({ line: int({ minimum: 0 }), type: str(), reason: str(), source: str() });
const RULE_FORMAT = {
  format: str(),
  contentType: str(),
  content: str(),
  stats: obj({
    format: str(),
    converted: int({ minimum: 0 }),
    skipped: int({ minimum: 0 }),
    total: int({ minimum: 0 }),
    strategy: str(),
  }),
  // 与 rule-formats/service.ts 的 MAX_SKIPPED_ITEMS 同值：跳过明细统一封顶 500。
  skipped: arr(SKIPPED_ITEM, { maxItems: 500 }),
  lastModified: str(),
};
const RULE_FORMAT_RESPONSE = dataOf(
  obj(RULE_FORMAT, ['format', 'contentType', 'content', 'stats']),
);

const VERSION_META = obj({
  id: int(),
  resourceId: int(),
  versionNo: int(),
  createdAt: str(),
  actor: str(),
  source: str(),
  contentBytes: int({ minimum: 0 }),
  contentHash: str(),
  summary: {},
  restoredFromVersionNo: { type: ['integer', 'null'] },
  payloadVersion: int(),
  isCurrent: bool(),
  aiFlags: {
    type: ['object', 'null'],
    additionalProperties: false,
    properties: { allowPrivate: bool(), requiresAuth: bool() },
  },
});
const VERSION_LIST_RESPONSE = obj(
  {
    data: arr(VERSION_META),
    pagination: PAGINATION,
    meta: obj(
      {
        currentVersionId: { type: ['integer', 'null'] },
        currentVersionNo: { type: ['integer', 'null'] },
        retention: obj({ count: int(), days: int() }, ['count', 'days']),
        note: str(),
      },
      ['currentVersionId', 'currentVersionNo', 'retention', 'note'],
    ),
  },
  ['data', 'pagination', 'meta'],
);

const DIFF_FIELD = obj({ key: str(), label: str(), oldValue: {}, newValue: {} });
const DIFF_LINE = obj({
  type: str({ enum: ['equal', 'add', 'del', 'gap'] }),
  oldNo: int(),
  newNo: int(),
  text: str(),
  count: int(),
});
const VERSION_DIFF_RESPONSE = dataOf(
  obj({
    from: {},
    to: {},
    identical: bool(),
    truncated: bool(),
    fields: arr(DIFF_FIELD),
    lines: arr(DIFF_LINE),
    counts: obj({ addedLines: int(), removedLines: int(), changedFields: int() }, [
      'addedLines',
      'removedLines',
      'changedFields',
    ]),
    redaction: obj({ applied: bool(), sensitiveKeys: arr(str()) }, ['applied', 'sensitiveKeys']),
  }),
);

const RESTORE_RESPONSE = dataOf(
  obj(
    {
      resourceId: int(),
      revision: int(),
      updatedAt: str(),
      version: VERSION_META,
      warnings: WARNINGS,
    },
    ['resourceId', 'revision', 'updatedAt', 'version', 'warnings'],
  ),
);

const SYNC_RESPONSE = dataOf(
  obj(
    {
      resource: { ...RESOURCE_VIEW, type: ['object', 'null'] },
      changed: bool(),
      warnings: WARNINGS,
    },
    ['changed', 'warnings'],
  ),
);

const AVAILABILITY_BUCKET = obj(
  {
    bucket: str(),
    label: str(),
    requests: int(),
    ok: int(),
    fail: int(),
    attempted: int(),
    availability: { type: ['number', 'null'] },
    avgFirstByteMs: int(),
    latencySamples: int(),
  },
  ['bucket', 'label', 'requests', 'ok', 'fail', 'attempted', 'availability'],
);
const AVAILABILITY_TOTALS = obj({
  requests: int(),
  ok: int(),
  fail: int(),
  attempted: int(),
  availability: { type: ['number', 'null'] },
  avgFirstByteMs: int(),
  avgDurationMs: int(),
  latencySamples: int(),
  lastSeenAt: { type: ['string', 'null'] },
});
const AVAILABILITY_RESPONSE = dataOf(
  obj(
    {
      resourceId: int(),
      resourceName: str(),
      model: str(),
      range: str(),
      since: str(),
      labels: arr(str()),
      buckets: arr(AVAILABILITY_BUCKET),
      current: AVAILABILITY_TOTALS,
      totals: AVAILABILITY_TOTALS,
    },
    [
      'resourceId',
      'resourceName',
      'model',
      'range',
      'since',
      'labels',
      'buckets',
      'current',
      'totals',
    ],
  ),
);

const TVBOX_UPDATE_RESPONSE = dataOf(obj({ resource: RESOURCE_VIEW }, ['resource']));
const TVBOX_PREVIEW_RESPONSE = dataOf(
  obj(
    {
      resourceId: int(),
      resourceName: str(),
      channels: arr(obj({ name: str(), group: str(), tvgId: str(), epg: str(), logo: str() })),
      channelCount: int(),
      truncated: bool(),
      source: str(),
      multiRepo: bool(),
      warnings: WARNINGS,
    },
    [
      'resourceId',
      'resourceName',
      'channels',
      'channelCount',
      'truncated',
      'source',
      'multiRepo',
      'warnings',
    ],
  ),
);

export const SCHEMAS = Object.freeze({
  ResourceStats: RESOURCE_STATS,
  ResourceAi: RESOURCE_AI,
  ResourceSummary: RESOURCE_SUMMARY,
  ResourceView: RESOURCE_VIEW,
  ResourceCreate: RESOURCE_CREATE,
  ResourceUpdate: RESOURCE_UPDATE,
  ResourceMutationResponse: RESOURCE_MUTATION,
  ResourceDetailResponse: RESOURCE_DETAIL,
  ResourceListResponse: RESOURCE_LIST,
  ResourcesListQuery: RESOURCES_LIST_QUERY,
  ResourceValidationQuery: RESOURCE_VALIDATION_QUERY,
  ResourceRulesAuditQuery: RESOURCE_RULES_AUDIT_QUERY,
  ResourceVersionsQuery: PAGINATION_QUERY,
  ResourceVersionDiffQuery: VERSION_DIFF_QUERY,
  ResourceAvailabilityQuery: AVAILABILITY_QUERY,
  ResourceRuleFormatQuery: RULE_FORMAT_PREVIEW_QUERY,
  ResourceValidationResponse: VALIDATION_RESPONSE,
  ResourceRulesAuditResponse: RULES_AUDIT_RESPONSE,
  ResourceImportRequest: IMPORT_REQUEST,
  ResourceImportResponse: IMPORT_RESPONSE,
  RuleFormatPreviewResponse: RULE_FORMAT_RESPONSE,
  ResourceVersionMeta: VERSION_META,
  ResourceVersionListResponse: VERSION_LIST_RESPONSE,
  ResourceVersionDiffResponse: VERSION_DIFF_RESPONSE,
  ResourceRestoreResponse: RESTORE_RESPONSE,
  ResourceSyncResponse: SYNC_RESPONSE,
  ResourceAvailabilityResponse: AVAILABILITY_RESPONSE,
  ResourceAiKeyRevealResponse: REVEAL_RESPONSE,
  ResourceUpstreamKey: UPSTREAM_KEY,
  ResourceUpstreamKeyCreate: UPSTREAM_KEY_CREATE,
  ResourceUpstreamKeyUpdate: UPSTREAM_KEY_UPDATE,
  ResourceUpstreamKeyOrder: UPSTREAM_KEY_ORDER,
  ResourceUpstreamKeyTest: UPSTREAM_KEY_TEST,
  ResourceUpstreamKeyListResponse: UPSTREAM_KEY_LIST_RESPONSE,
  ResourceUpstreamKeyResponse: UPSTREAM_KEY_RESPONSE,
  ResourceUpstreamKeyTestResponse: UPSTREAM_KEY_TEST_RESPONSE,
  ResourceTvboxTemplates: TVBOX_TEMPLATES,
  ResourceTvboxUpdateResponse: TVBOX_UPDATE_RESPONSE,
  ResourceTvboxPreviewResponse: TVBOX_PREVIEW_RESPONSE,
  ResourceIdParams: RESOURCE_ID_PARAMS,
  ResourceVersionParams: RESOURCE_VERSION_PARAMS,
  ResourceKeyParams: RESOURCE_KEY_PARAMS,
});

export { ROUTES } from './resources-routes-contracts.js';
