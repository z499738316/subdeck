/*
 * 取证 / 诊断工具契约响应 schema 与 schema 映射（Phase 3 批次 2）：
 * 响应为显式字段白名单（封闭对象），与工具投影逐键一致；查询 schema 与工具分发共用同一常量。
 */
import { TOOL_INPUT_SCHEMAS } from '../../../modules/ai-workbench/tools/schemas.js';

type Schema = Record<string, unknown>;
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const num = (extra: Schema = {}): Schema => ({ type: 'number', ...extra });
const bool = (): Schema => ({ type: 'boolean' });
const arrayOf = (items: Schema, maxItems?: number): Schema => ({
  type: 'array',
  ...(maxItems ? { maxItems } : {}),
  items,
});
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});
const dataResponse = (schema: Schema): Schema => obj({ data: schema }, ['data']);
const WINDOW = obj({ from: num(), to: num() }, ['from', 'to']);

const ACCESS_ERRORS_RESPONSE = obj(
  {
    range: str(),
    window: WINDOW,
    totalRequests: num(),
    totalErrors: num(),
    byStatusClass: arrayOf(obj({ statusClass: str(), count: num() }, ['statusClass', 'count'])),
    byRoute: arrayOf(
      obj(
        {
          route: str(),
          method: str(),
          statusClass: str(),
          count: num(),
          errors: num(),
          lastErrorAt: num(),
        },
        ['route', 'method', 'statusClass', 'count', 'errors', 'lastErrorAt'],
      ),
    ),
    targets: arrayOf(
      obj(
        {
          kind: str(),
          targetType: str(),
          targetId: num(),
          targetName: str(),
          errors: num(),
          lastErrorAt: num(),
        },
        ['kind', 'targetType', 'targetId', 'targetName', 'errors', 'lastErrorAt'],
      ),
    ),
    fallbackHits: num(),
    fallbackByTarget: arrayOf(
      obj({ targetType: str(), targetId: num(), targetName: str(), hits: num() }, [
        'targetType',
        'targetId',
        'targetName',
        'hits',
      ]),
    ),
    truncated: bool(),
    retentionNote: str(),
  },
  [
    'range',
    'window',
    'totalRequests',
    'totalErrors',
    'byStatusClass',
    'byRoute',
    'targets',
    'fallbackHits',
    'fallbackByTarget',
    'truncated',
    'retentionNote',
  ],
);

const SUBSCRIPTION_CHECKS_RESPONSE = obj(
  {
    range: str(),
    window: WINDOW,
    items: arrayOf(
      obj(
        {
          subscriptionName: str(),
          displayName: str(),
          trigger: str(),
          status: str(),
          httpStatus: num(),
          errorKind: str(),
          checkedAt: str(),
        },
        [
          'subscriptionName',
          'displayName',
          'trigger',
          'status',
          'httpStatus',
          'errorKind',
          'checkedAt',
        ],
      ),
    ),
    total: num(),
    truncated: bool(),
    retentionNote: str(),
  },
  ['range', 'window', 'items', 'total', 'truncated', 'retentionNote'],
);

const AI_FAILURE_TIMELINE_RESPONSE = obj(
  {
    range: str(),
    window: WINDOW,
    failures: arrayOf(
      obj(
        {
          at: num(),
          aggregateId: num(),
          aggregateName: str(),
          model: str(),
          candidateIndex: num(),
          attempts: num(),
          clientStatus: num(),
          upstreamStatus: num(),
          errorCategory: str(),
        },
        [
          'at',
          'aggregateId',
          'aggregateName',
          'model',
          'candidateIndex',
          'attempts',
          'clientStatus',
          'upstreamStatus',
          'errorCategory',
        ],
      ),
    ),
    total: num(),
    circuits: arrayOf(
      obj(
        {
          aggregateId: num(),
          aggregateName: str(),
          model: str(),
          consecutiveFailures: num(),
          lastFailureAt: num(),
          status: str(),
        },
        ['aggregateId', 'aggregateName', 'model', 'consecutiveFailures', 'lastFailureAt', 'status'],
      ),
    ),
    truncated: bool(),
    retentionNote: str(),
  },
  ['range', 'window', 'failures', 'total', 'circuits', 'truncated', 'retentionNote'],
);

const MCP_CHECK_STATUS_RESPONSE = obj(
  {
    servers: arrayOf(
      obj(
        {
          serverId: num(),
          name: str(),
          kind: str(),
          enabled: bool(),
          status: str(),
          checkedAt: str(),
          errorCode: str(),
        },
        ['serverId', 'name', 'kind', 'enabled', 'status', 'checkedAt', 'errorCode'],
      ),
    ),
    historyAvailable: bool(),
    history: arrayOf(
      obj({ serverId: num(), status: str(), checkedAt: str() }, [
        'serverId',
        'status',
        'checkedAt',
      ]),
    ),
    historyNote: str(),
    truncated: bool(),
  },
  ['servers', 'historyAvailable', 'history', 'historyNote', 'truncated'],
);

const OBJECT_HISTORY_RESPONSE = obj(
  {
    objectType: str(),
    objectId: num(),
    subscriptionId: str(),
    found: bool(),
    name: str(),
    versions: arrayOf(
      obj(
        {
          versionNo: num(),
          createdAt: str(),
          source: str(),
          actor: str(),
          contentBytes: num(),
        },
        ['versionNo', 'createdAt', 'source', 'actor', 'contentBytes'],
      ),
    ),
    auditEvents: arrayOf(
      obj(
        {
          at: str(),
          action: str(),
          targetType: str(),
          targetId: num(),
          targetName: str(),
        },
        ['at', 'action', 'targetType', 'targetId', 'targetName'],
      ),
    ),
    truncated: bool(),
    retentionNote: str(),
  },
  [
    'objectType',
    'objectId',
    'subscriptionId',
    'found',
    'name',
    'versions',
    'auditEvents',
    'truncated',
    'retentionNote',
  ],
);

const STATUS_EVENT_RESPONSE = obj(
  {
    found: bool(),
    event: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: [
        'id',
        'title',
        'status',
        'scopeType',
        'scopeLabel',
        'createdAt',
        'updatedAt',
        'resolvedAt',
      ],
      properties: {
        id: num(),
        title: str(),
        status: str(),
        scopeType: str(),
        scopeLabel: str(),
        createdAt: str(),
        updatedAt: str(),
        resolvedAt: str(),
      },
    },
    updates: arrayOf(
      obj({ status: str(), note: str(), createdAt: str() }, ['status', 'note', 'createdAt']),
    ),
    monitorChanges: arrayOf(
      obj(
        {
          monitorId: num(),
          monitorName: str(),
          fromStatus: str(),
          toStatus: str(),
          at: str(),
        },
        ['monitorId', 'monitorName', 'fromStatus', 'toStatus', 'at'],
      ),
    ),
    truncated: bool(),
  },
  ['found', 'event', 'updates', 'monitorChanges', 'truncated'],
);

const DIAGNOSE_RESPONSE = obj(
  {
    range: str(),
    window: WINDOW,
    timeline: arrayOf(
      obj({ at: num(), source: str(), description: str(), mark: str(), evidence: str() }, [
        'at',
        'source',
        'description',
        'mark',
        'evidence',
      ]),
    ),
    findings: arrayOf(
      obj(
        {
          id: str(),
          type: str(),
          typeLabel: str(),
          status: str(),
          confidence: str(),
          evidence: str(),
          summary: str(),
        },
        ['id', 'type', 'typeLabel', 'status', 'confidence', 'evidence', 'summary'],
      ),
    ),
    rootCause: obj(
      {
        status: str(),
        findingId: str(),
        candidates: arrayOf(
          obj({ type: str(), typeLabel: str(), status: str(), confidence: str() }, [
            'type',
            'typeLabel',
            'status',
            'confidence',
          ]),
        ),
      },
      ['status', 'findingId', 'candidates'],
    ),
    fixSteps: arrayOf(
      obj({ id: str(), mode: str(), text: str(), proposalHint: str() }, [
        'id',
        'mode',
        'text',
        'proposalHint',
      ]),
    ),
    coverage: obj(
      {
        faces: arrayOf(
          obj({ face: str(), status: str(), note: str() }, ['face', 'status', 'note']),
        ),
        retentionNote: str(),
      },
      ['faces', 'retentionNote'],
    ),
    truncated: bool(),
  },
  ['range', 'window', 'timeline', 'findings', 'rootCause', 'fixSteps', 'coverage', 'truncated'],
);

const NULLABLE_VERSION_META = {
  type: ['object', 'null'],
  additionalProperties: false,
  required: ['versionNo', 'createdAt', 'actor', 'source', 'contentBytes'],
  properties: {
    versionNo: num(),
    createdAt: str(),
    actor: str(),
    source: str(),
    contentBytes: num(),
  },
};

const CONFIG_CHANGES_RESPONSE = obj(
  {
    range: str(),
    window: WINDOW,
    events: arrayOf(
      obj(
        {
          at: str(),
          action: str(),
          targetType: str(),
          targetId: num(),
          targetName: str(),
          username: str(),
          source: str(),
          proposal: str(),
        },
        ['at', 'action', 'targetType', 'targetId', 'targetName', 'username', 'source', 'proposal'],
      ),
    ),
    total: num(),
    truncated: bool(),
    empty: bool(),
    retentionNote: str(),
  },
  ['range', 'window', 'events', 'total', 'truncated', 'empty', 'retentionNote'],
);

const CONFIG_DIFF_RESPONSE = obj(
  {
    found: bool(),
    error: str(),
    message: str(),
    objectType: str(),
    objectId: num(),
    objectKind: str(),
    from: NULLABLE_VERSION_META,
    to: NULLABLE_VERSION_META,
    identical: bool(),
    counts: obj(
      {
        added: num(),
        removed: num(),
        changedFields: num(),
        fromBytes: num(),
        toBytes: num(),
        truncated: bool(),
        redacted: bool(),
      },
      ['added', 'removed', 'changedFields', 'fromBytes', 'toBytes', 'truncated', 'redacted'],
    ),
    lines: arrayOf(
      obj({ type: str(), text: str(), sensitive: bool() }, ['type', 'text', 'sensitive']),
    ),
    fields: arrayOf(
      obj({ field: str(), label: str(), fromBytes: num(), toBytes: num() }, [
        'field',
        'label',
        'fromBytes',
        'toBytes',
      ]),
    ),
    note: str(),
  },
  [
    'found',
    'error',
    'message',
    'objectType',
    'objectId',
    'objectKind',
    'from',
    'to',
    'identical',
    'counts',
    'lines',
    'fields',
    'note',
  ],
);

const CONFIG_IMPACT_RESPONSE = obj(
  {
    found: bool(),
    error: str(),
    message: str(),
    objectType: str(),
    objectId: num(),
    objectKind: str(),
    targetName: str(),
    publicLinkExists: bool(),
    aggregates: num(),
    publicLinks: num(),
    hiddenLinks: num(),
    cacheEntries: num(),
    boundTokens: num(),
    aiMappings: num(),
    subscriptions: num(),
    impactAggregates: arrayOf(
      obj({ id: num(), name: str(), kind: str(), hidden: bool(), note: str() }, [
        'id',
        'name',
        'kind',
        'hidden',
        'note',
      ]),
    ),
    truncated: bool(),
    notes: arrayOf(str()),
  },
  [
    'found',
    'error',
    'message',
    'objectType',
    'objectId',
    'objectKind',
    'targetName',
    'publicLinkExists',
    'aggregates',
    'publicLinks',
    'hiddenLinks',
    'cacheEntries',
    'boundTokens',
    'aiMappings',
    'subscriptions',
    'impactAggregates',
    'truncated',
    'notes',
  ],
);

const NOTIFICATION_CHANNELS_RESPONSE = obj(
  {
    items: arrayOf(
      obj(
        {
          id: num(),
          name: str(),
          channelType: str(),
          typeLabel: str(),
          enabled: bool(),
          sendable: bool(),
        },
        ['id', 'name', 'channelType', 'typeLabel', 'enabled', 'sendable'],
      ),
    ),
  },
  ['items'],
);

export const AI_WORKBENCH_FORENSIC_SCHEMAS: Record<string, Schema> = {
  AiWorkbenchForensicDiagnoseQuery: TOOL_INPUT_SCHEMAS.diagnose_issue,
  AiWorkbenchForensicAccessErrorsQuery: TOOL_INPUT_SCHEMAS.get_access_errors,
  AiWorkbenchForensicSubscriptionChecksQuery: TOOL_INPUT_SCHEMAS.get_subscription_checks,
  AiWorkbenchForensicAiFailuresQuery: TOOL_INPUT_SCHEMAS.get_ai_failure_timeline,
  AiWorkbenchForensicMcpChecksQuery: TOOL_INPUT_SCHEMAS.get_mcp_check_status,
  AiWorkbenchForensicObjectHistoryQuery: TOOL_INPUT_SCHEMAS.get_object_history,
  AiWorkbenchForensicStatusEventQuery: TOOL_INPUT_SCHEMAS.get_status_event,
  AiWorkbenchForensicConfigChangesQuery: TOOL_INPUT_SCHEMAS.get_config_changes,
  AiWorkbenchForensicConfigDiffQuery: TOOL_INPUT_SCHEMAS.diff_config_version,
  AiWorkbenchForensicConfigImpactQuery: TOOL_INPUT_SCHEMAS.analyze_config_impact,
  AiWorkbenchForensicDiagnoseResponse: dataResponse(DIAGNOSE_RESPONSE),
  AiWorkbenchForensicAccessErrorsResponse: dataResponse(ACCESS_ERRORS_RESPONSE),
  AiWorkbenchForensicSubscriptionChecksResponse: dataResponse(SUBSCRIPTION_CHECKS_RESPONSE),
  AiWorkbenchForensicAiFailuresResponse: dataResponse(AI_FAILURE_TIMELINE_RESPONSE),
  AiWorkbenchForensicMcpChecksResponse: dataResponse(MCP_CHECK_STATUS_RESPONSE),
  AiWorkbenchForensicObjectHistoryResponse: dataResponse(OBJECT_HISTORY_RESPONSE),
  AiWorkbenchForensicStatusEventResponse: dataResponse(STATUS_EVENT_RESPONSE),
  AiWorkbenchForensicConfigChangesResponse: dataResponse(CONFIG_CHANGES_RESPONSE),
  AiWorkbenchForensicConfigDiffResponse: dataResponse(CONFIG_DIFF_RESPONSE),
  AiWorkbenchForensicConfigImpactResponse: dataResponse(CONFIG_IMPACT_RESPONSE),
  AiWorkbenchForensicsNotificationChannelsResponse: dataResponse(NOTIFICATION_CHANNELS_RESPONSE),
};
