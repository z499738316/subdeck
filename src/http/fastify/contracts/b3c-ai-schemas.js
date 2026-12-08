/* AI 管理契约（纯常量）。 */
import { arr, bool, int, nullable, num, obj, str, PAGINATION_REF } from './b3c-view-common.js';
import { RESOURCE_AI_INPUT } from './resources-schemas.js';
export const AI_USAGE_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    scope: str({ enum: ['aggregate', 'model'] }),
    period: str({ enum: ['day', 'month'] }),
    page: int({ minimum: 1, maximum: 1_000_000 }),
    pageSize: int({ minimum: 1, maximum: 200 }),
  },
};

export const AI_USAGE_EXPORT_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    section: str({ enum: ['budget', 'channels'] }),
    scope: str({ enum: ['aggregate', 'model'] }),
    period: str({ enum: ['day', 'month'] }),
    range: str({ enum: ['24h', '7d', '30d'] }),
    tzMinutes: int({ minimum: -1439, maximum: 1439 }),
    channel: str({ maxLength: 200 }),
    model: str({ maxLength: 120 }),
  },
};

/** 预算预测（只读附加字段）：percent 允许 >100，不参与现有 percent/status 语义。 */
const AI_USAGE_PREDICTION = obj(
  {
    status: str({ enum: ['unavailable', 'exhausted', 'none', 'zero', 'ok'] }),
    percent: nullable(num({ minimum: 0 })),
    projectedTokens: nullable(int({ minimum: 0 })),
    projectedCost: nullable(num({ minimum: 0 })),
    limitAt: str(),
    elapsedPercent: num({ minimum: 0, maximum: 100 }),
  },
  ['status', 'percent', 'projectedTokens', 'projectedCost', 'limitAt', 'elapsedPercent'],
);

const AI_USAGE_LIMITS = obj(
  {
    tokens: nullable(int({ minimum: 0 })),
    cost: nullable(num({ minimum: 0 })),
  },
  ['tokens', 'cost'],
);

export const AI_USAGE_ITEM = obj(
  {
    scope: str({ enum: ['aggregate', 'model'] }),
    scopeId: int({ minimum: 0 }),
    name: str(),
    period: str({ enum: ['day', 'month'] }),
    periodKey: str(),
    resetAt: str(),
    enabled: bool(),
    active: bool(),
    hardAction: str(),
    softPercent: int({ minimum: 1 }),
    limits: AI_USAGE_LIMITS,
    tokenBudgetApplicable: bool(),
    tokensIn: num({ minimum: 0 }),
    tokensOut: num({ minimum: 0 }),
    tokens: num({ minimum: 0 }),
    requests: num({ minimum: 0 }),
    billableRequests: num({ minimum: 0 }),
    characters: num({ minimum: 0 }),
    audioSeconds: num({ minimum: 0 }),
    images: num({ minimum: 0 }),
    videoSeconds: num({ minimum: 0 }),
    estimatedRequests: num({ minimum: 0 }),
    cost: num({ minimum: 0 }),
    costUnknown: num({ minimum: 0 }),
    percent: nullable(num({ minimum: 0 })),
    status: str(),
    lastAlertAt: str(),
    prediction: AI_USAGE_PREDICTION,
  },
  [
    'scope',
    'scopeId',
    'name',
    'period',
    'periodKey',
    'resetAt',
    'enabled',
    'active',
    'hardAction',
    'softPercent',
    'limits',
    'tokenBudgetApplicable',
    'tokensIn',
    'tokensOut',
    'tokens',
    'requests',
    'billableRequests',
    'characters',
    'audioSeconds',
    'images',
    'videoSeconds',
    'estimatedRequests',
    'cost',
    'costUnknown',
    'percent',
    'status',
    'lastAlertAt',
    'prediction',
  ],
);

export const AI_USAGE_RESPONSE = obj(
  {
    data: arr(AI_USAGE_ITEM),
    pagination: PAGINATION_REF,
    meta: obj(
      {
        scope: str({ enum: ['aggregate', 'model'] }),
        period: str({ enum: ['day', 'month'] }),
        periodKey: str(),
        resetAt: str(),
        enforcement: bool(),
      },
      ['scope', 'period', 'periodKey', 'resetAt', 'enforcement'],
    ),
  },
  ['data', 'pagination', 'meta'],
);

export const AI_MODEL_TEST_REQUEST = {
  type: 'object',
  additionalProperties: false,
  properties: {
    resourceId: int({ minimum: 1 }),
    ai: RESOURCE_AI_INPUT,
  },
};

export const AI_MODEL_TEST_RESPONSE = obj(
  {
    data: obj(
      {
        result: obj({
          ok: bool(),
          protocol: str(),
          model: str(),
          latencyMs: int({ minimum: 0 }),
          status: int({ minimum: 0 }),
          results: arr(
            obj({
              type: str(),
              ok: bool(),
              latencyMs: int({ minimum: 0 }),
              status: int({ minimum: 0 }),
              audioBytes: int({ minimum: 0 }),
            }),
          ),
          audio: str(),
          audioContentType: str(),
          audioBytes: int({ minimum: 0 }),
          audioError: obj({ code: str() }),
        }),
        warnings: arr(str()),
      },
      ['result', 'warnings'],
    ),
  },
  ['data'],
);

export const AI_MODEL_FETCH_REQUEST = obj(
  {
    resourceId: int({ minimum: 1 }),
    baseUrl: str({ minLength: 1, maxLength: 2048, pattern: '^https?://' }),
    auth: str({ enum: ['auto', 'bearer', 'x-api-key', 'none'] }),
    apiKey: str({ maxLength: 4096 }),
  },
  ['baseUrl'],
);

export const AI_MODEL_FETCH_RESPONSE = obj(
  {
    data: obj(
      {
        ok: bool({ enum: [true] }),
        baseUrl: str(),
        models: arr(obj({ id: str() }, ['id'])),
        count: int({ minimum: 0 }),
        truncated: bool(),
        emptyMessage: str(),
      },
      ['ok', 'baseUrl', 'models', 'count', 'truncated', 'emptyMessage'],
    ),
  },
  ['data'],
);
