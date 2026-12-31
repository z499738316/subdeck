/*
 * 预算管家 3 条只读路由的响应 schema 与查询 schema 映射（Phase 4 批 4）：
 * 响应为显式字段白名单（封闭对象），与工具投影模板逐键一致；可空数值显式允许 null。
 */
import { TOOL_INPUT_SCHEMAS } from '../../../modules/ai-workbench/tools/schemas.js';

type Schema = Record<string, unknown>;
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const num = (extra: Schema = {}): Schema => ({ type: 'number', ...extra });
const nullableNum = (): Schema => ({ type: ['number', 'null'] });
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

const ERROR = obj({ step: str(), errorCode: str(), httpStatus: num(), message: str() }, [
  'step',
  'errorCode',
  'httpStatus',
  'message',
]);
const COMMON_FIELDS: Schema = {
  ok: bool(),
  summary: str(),
  checkedAt: str(),
  latencyMs: num(),
  errors: arrayOf(ERROR),
  notes: arrayOf(str()),
};
const COMMON_REQUIRED = ['ok', 'summary', 'checkedAt', 'latencyMs', 'errors', 'notes'];
const reportSchema = (extra: Schema, extraRequired: string[]): Schema =>
  obj({ ...COMMON_FIELDS, ...extra }, [...COMMON_REQUIRED, ...extraRequired]);

const PREDICTION = obj({ status: str(), percent: nullableNum(), limitAt: str() }, [
  'status',
  'percent',
  'limitAt',
]);
const PERIOD_SLOT = obj(
  {
    limitTokens: nullableNum(),
    limitCost: nullableNum(),
    usedTokens: num(),
    usedCost: num(),
    percent: nullableNum(),
    status: str(),
    prediction: PREDICTION,
  },
  ['limitTokens', 'limitCost', 'usedTokens', 'usedCost', 'percent', 'status', 'prediction'],
);

const ROUTING_TARGET = obj(
  {
    resourceId: num(),
    model: str(),
    targetType: str(),
    mapping: str(),
    priority: num(),
    weight: num(),
  },
  ['resourceId', 'model', 'targetType', 'mapping', 'priority', 'weight'],
);

const ANALYSIS_RESPONSE = reportSchema(
  {
    window: obj({ days: num(), startAt: str(), endAt: str(), timezone: str() }, [
      'days',
      'startAt',
      'endAt',
      'timezone',
    ]),
    coverage: obj({ countersDays: num(), logRetentionDays: num(), notes: arrayOf(str()) }, [
      'countersDays',
      'logRetentionDays',
      'notes',
    ]),
    overview: obj(
      {
        requests: num(),
        billableRequests: num(),
        tokensIn: num(),
        tokensOut: num(),
        cost: num(),
        costUnknownRequests: num(),
        estimatedRequests: num(),
      },
      [
        'requests',
        'billableRequests',
        'tokensIn',
        'tokensOut',
        'cost',
        'costUnknownRequests',
        'estimatedRequests',
      ],
    ),
    costNote: str(),
    trend: arrayOf(
      obj({ day: str(), requests: num(), tokensIn: num(), tokensOut: num(), cost: num() }, [
        'day',
        'requests',
        'tokensIn',
        'tokensOut',
        'cost',
      ]),
    ),
    byModel: arrayOf(
      obj({ name: str(), requests: num(), tokens: num(), cost: num() }, [
        'name',
        'requests',
        'tokens',
        'cost',
      ]),
    ),
    byAggregate: arrayOf(
      obj({ id: num(), name: str(), requests: num(), tokens: num(), cost: num() }, [
        'id',
        'name',
        'requests',
        'tokens',
        'cost',
      ]),
    ),
    byRole: arrayOf(
      obj({ id: num(), name: str(), requests: num(), tokensIn: num(), tokensOut: num() }, [
        'id',
        'name',
        'requests',
        'tokensIn',
        'tokensOut',
      ]),
    ),
    quality: obj(
      {
        qualitySource: str(),
        successRate: nullableNum(),
        errorRate: nullableNum(),
        latencyAvgMs: nullableNum(),
        latencyP95Ms: nullableNum(),
        retryShare: nullableNum(),
        estimatedShare: nullableNum(),
        errorCategories: arrayOf(obj({ category: str(), count: num() }, ['category', 'count'])),
      },
      [
        'qualitySource',
        'successRate',
        'errorRate',
        'latencyAvgMs',
        'latencyP95Ms',
        'retryShare',
        'estimatedShare',
        'errorCategories',
      ],
    ),
    recommendations: arrayOf(
      obj({ recommendationCode: str(), message: str() }, ['recommendationCode', 'message']),
    ),
  },
  [
    'window',
    'coverage',
    'overview',
    'costNote',
    'trend',
    'byModel',
    'byAggregate',
    'byRole',
    'quality',
    'recommendations',
  ],
);

const ANOMALY_RESPONSE = reportSchema(
  {
    window: obj({ days: num(), baselineStartAt: str(), baselineEndAt: str(), timezone: str() }, [
      'days',
      'baselineStartAt',
      'baselineEndAt',
      'timezone',
    ]),
    coverage: obj({ countersDays: num(), logRetentionDays: num(), noBaselineCount: num() }, [
      'countersDays',
      'logRetentionDays',
      'noBaselineCount',
    ]),
    hasAnomaly: bool(),
    anomalies: arrayOf(
      obj(
        {
          anomalyCode: str(),
          window: str(),
          scope: str(),
          scopeId: num(),
          scopeName: str(),
          metric: str(),
          observed: num(),
          baselineAvg: num(),
          ratio: num(),
          message: str(),
        },
        [
          'anomalyCode',
          'window',
          'scope',
          'scopeId',
          'scopeName',
          'metric',
          'observed',
          'baselineAvg',
          'ratio',
          'message',
        ],
      ),
    ),
    thresholds: obj(
      {
        ratio: num(),
        minRequests: num(),
        minTokens: num(),
        minCost: num(),
        errorRateRatio: num(),
        minErrorRate: num(),
        minRequestsForErrorRate: num(),
        maxAnomalies: num(),
      },
      [
        'ratio',
        'minRequests',
        'minTokens',
        'minCost',
        'errorRateRatio',
        'minErrorRate',
        'minRequestsForErrorRate',
        'maxAnomalies',
      ],
    ),
    rules: arrayOf(
      obj({ rule: str(), evaluated: bool(), reason: str() }, ['rule', 'evaluated', 'reason']),
    ),
  },
  ['window', 'coverage', 'hasAnomaly', 'anomalies', 'thresholds', 'rules'],
);

const STATUS_RESPONSE = reportSchema(
  {
    scope: str(),
    enforcement: bool(),
    periods: obj(
      {
        day: obj({ label: str(), startAt: str(), resetAt: str() }, ['label', 'startAt', 'resetAt']),
        month: obj({ label: str(), startAt: str(), resetAt: str() }, [
          'label',
          'startAt',
          'resetAt',
        ]),
      },
      ['day', 'month'],
    ),
    aggregates: arrayOf(
      obj(
        {
          id: num(),
          name: str(),
          enabled: bool(),
          budgetActive: bool(),
          routing: obj({ mode: str(), targets: arrayOf(ROUTING_TARGET) }, ['mode', 'targets']),
          day: PERIOD_SLOT,
          month: PERIOD_SLOT,
        },
        ['id', 'name', 'enabled', 'budgetActive', 'routing', 'day', 'month'],
      ),
    ),
    accessKeys: obj({ withLimits: num(), overLimit: num(), warned: num() }, [
      'withLimits',
      'overLimit',
      'warned',
    ]),
    models: obj({ budgetsConfigured: num(), executed: bool(), note: str() }, [
      'budgetsConfigured',
      'executed',
      'note',
    ]),
    workbenchRoles: arrayOf(
      obj(
        {
          id: num(),
          name: str(),
          enabled: bool(),
          budgetConfigured: bool(),
          day: PERIOD_SLOT,
          month: PERIOD_SLOT,
        },
        ['id', 'name', 'enabled', 'budgetConfigured', 'day', 'month'],
      ),
    ),
  },
  ['scope', 'enforcement', 'periods', 'aggregates', 'accessKeys', 'models', 'workbenchRoles'],
);

export const AI_WORKBENCH_BUDGET_SCHEMAS: Record<string, Schema> = {
  AiWorkbenchBudgetUsageAnalysisQuery: TOOL_INPUT_SCHEMAS.analyze_ai_usage,
  AiWorkbenchBudgetSpendAnomalyQuery: TOOL_INPUT_SCHEMAS.detect_ai_spend_anomaly,
  AiWorkbenchBudgetStatusQuery: TOOL_INPUT_SCHEMAS.get_ai_budget_status,
  AiWorkbenchBudgetUsageAnalysisResponse: dataResponse(ANALYSIS_RESPONSE),
  AiWorkbenchBudgetSpendAnomalyResponse: dataResponse(ANOMALY_RESPONSE),
  AiWorkbenchBudgetStatusResponse: dataResponse(STATUS_RESPONSE),
};
