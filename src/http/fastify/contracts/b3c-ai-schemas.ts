/* AI 管理契约（纯常量）。 */
import { QUOTA_ERROR_CODE_LIST } from '../../../modules/b5a/gateway/quota.js';
import { arr, bool, int, nullable, num, obj, str, PAGINATION_REF } from './b3c-view-common.js';
import { RESOURCE_AI_INPUT } from './resources-schemas.js';
import { AI_USAGE_SCOPES } from '../../../shared/ai/usage-scopes.js';

/**
 * 报表范围枚举单一来源在 shared/ai/usage-scopes.ts（T20-01）：4 处契约 schema
 * （AiUsageQuery / AiUsageExportQuery / AiUsageItem.scope / AiUsageResponse.meta.scope）、
 * 路由导出白名单与模块聚合同引一份常量；未知值一律 422，不静默回落。
 * 此处 re-export 供契约侧既有引用路径使用；只读工具 get_ai_usage 的入参枚举与
 * 本常量解耦，不随本批放开 workbench（T20-02，见 modules/ai-workbench/tools/schemas.ts）。
 */
export { AI_USAGE_SCOPES };
export type { AiUsageScope } from '../../../shared/ai/usage-scopes.js';

export const AI_USAGE_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    scope: str({ enum: [...AI_USAGE_SCOPES] }),
    period: str({ enum: ['day', 'month'] }),
    page: int({ minimum: 1, maximum: 1_000_000 }),
    pageSize: int({ minimum: 1, maximum: 200 }),
  },
};

export const AI_USAGE_EXPORT_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    section: str({ enum: ['budget', 'channels', 'keys'] }),
    scope: str({ enum: [...AI_USAGE_SCOPES] }),
    period: str({ enum: ['day', 'month'] }),
    range: str({ enum: ['24h', '7d', '30d'] }),
    tzMinutes: int({ minimum: -1439, maximum: 1439 }),
    channel: str({ maxLength: 200 }),
    model: str({ maxLength: 120 }),
    aggregateId: int({ minimum: 1, maximum: 2_147_483_647 }),
    keyId: int({ minimum: 1, maximum: 2_147_483_647 }),
  },
};

export const AI_USAGE_KEYS_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    range: str({ enum: ['24h', '7d', '30d'] }),
    aggregateId: int({ minimum: 1, maximum: 2_147_483_647 }),
    keyId: int({ minimum: 1, maximum: 2_147_483_647 }),
    page: int({ minimum: 1, maximum: 1_000_000 }),
    pageSize: int({ minimum: 1, maximum: 200 }),
  },
};

export const AI_KEY_USAGE_ITEM = obj(
  {
    aggregateId: nullable(int({ minimum: 0 })),
    aggregateName: str(),
    keyId: nullable(int({ minimum: 1 })),
    keyName: str(),
    keyMask: str(),
    keyStatus: str({ enum: ['enabled', 'disabled', 'deleted', 'unattributed'] }),
    requests: int({ minimum: 0 }),
    billableRequests: int({ minimum: 0 }),
    failures: int({ minimum: 0 }),
    inputTokens: int({ minimum: 0 }),
    outputTokens: int({ minimum: 0 }),
    cacheReadTokens: int({ minimum: 0 }),
    cacheWriteTokens: int({ minimum: 0 }),
    characters: num({ minimum: 0 }),
    audioSeconds: num({ minimum: 0 }),
    images: num({ minimum: 0 }),
    videoSeconds: num({ minimum: 0 }),
    estimatedRequests: int({ minimum: 0 }),
    cost: num({ minimum: 0 }),
    costUnknown: int({ minimum: 0 }),
    costStatus: str({ enum: ['known', 'partial', 'unknown', 'none'] }),
  },
  [
    'aggregateId',
    'aggregateName',
    'keyId',
    'keyName',
    'keyMask',
    'keyStatus',
    'requests',
    'billableRequests',
    'failures',
    'inputTokens',
    'outputTokens',
    'cacheReadTokens',
    'cacheWriteTokens',
    'characters',
    'audioSeconds',
    'images',
    'videoSeconds',
    'estimatedRequests',
    'cost',
    'costUnknown',
    'costStatus',
  ],
);

export const AI_USAGE_KEYS_RESPONSE = obj(
  {
    data: arr(AI_KEY_USAGE_ITEM),
    pagination: PAGINATION_REF,
    meta: obj(
      {
        range: str({ enum: ['24h', '7d', '30d'] }),
        since: str(),
        totalRequests: int({ minimum: 0 }),
        attributedRequests: int({ minimum: 0 }),
        unattributedRequests: int({ minimum: 0 }),
      },
      ['range', 'since', 'totalRequests', 'attributedRequests', 'unattributedRequests'],
    ),
  },
  ['data', 'pagination', 'meta'],
);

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

/**
 * 预算/工作台共用报表行（批次 4 起 union 形状，按 scope 分三族；不兼容变更 §8-4）：
 * - aggregate / model / key 行：预算族全字段（聚合、密钥、限额、预测……）；
 * - workbench 行：只含角色名与数值（inputTokens/outputTokens/requests），cost=null
 *   语义「未定价」（无定价行，不是 0 元），不带密钥与聚合字段——键不存在而非空串（T20-03）；
 * required 只收敛为三族都提供的核心列；预算族列对 workbench 行缺省（序列化按
 * 缺省省略，不做 0 值伪装）。响应序列化对 required 缺省会抛错，本清单即运行期
 * 三族共同形状的事实来源，改动行形状时同步维护。
 */
export const AI_USAGE_ITEM = obj(
  {
    scope: str({ enum: [...AI_USAGE_SCOPES] }),
    scopeId: int({ minimum: 0 }),
    name: str(),
    aggregateId: nullable(int({ minimum: 0 })),
    aggregateName: str(),
    keyId: nullable(int({ minimum: 1 })),
    keyName: str(),
    keyMask: str(),
    keyEnabled: bool(),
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
    inputTokens: nullable(int({ minimum: 0 })),
    outputTokens: nullable(int({ minimum: 0 })),
    requests: num({ minimum: 0 }),
    billableRequests: num({ minimum: 0 }),
    characters: num({ minimum: 0 }),
    audioSeconds: num({ minimum: 0 }),
    images: num({ minimum: 0 }),
    videoSeconds: num({ minimum: 0 }),
    estimatedRequests: num({ minimum: 0 }),
    cost: nullable(num({ minimum: 0 })),
    costUnknown: num({ minimum: 0 }),
    percent: nullable(num({ minimum: 0 })),
    status: str(),
    lastAlertAt: str(),
    prediction: AI_USAGE_PREDICTION,
  },
  ['scope', 'scopeId', 'name', 'period', 'periodKey', 'resetAt', 'requests', 'cost'],
);

export const AI_USAGE_RESPONSE = obj(
  {
    data: arr(AI_USAGE_ITEM),
    pagination: PAGINATION_REF,
    meta: obj(
      {
        scope: str({ enum: [...AI_USAGE_SCOPES] }),
        period: str({ enum: ['day', 'month'] }),
        periodKey: str(),
        resetAt: str(),
        enforcement: bool(),
        /** 当前周期工作台 token 合计（输入+输出）：全部范围汇总含工作台、费用旁标注口径。 */
        workbenchTokens: int({ minimum: 0 }),
      },
      ['scope', 'period', 'periodKey', 'resetAt', 'enforcement', 'workbenchTokens'],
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

/**
 * 公开 AI 网关配额 429 的稳定错误字段（批次 5 自旧助手契约迁入 AI 管理契约）：
 * 完整响应仍按 OpenAI/Anthropic 错误信封。公开 /ai 端点不在 /api/v1 管理面路径内，
 * 此 schema 只登记错误码与 retryAfter 口径。
 */
export const AI_GATEWAY_QUOTA_ERROR = {
  ...obj(
    {
      code: str({ enum: [...QUOTA_ERROR_CODE_LIST] }),
      retryAfter: int({ minimum: 1, maximum: 60 }),
    },
    ['code', 'retryAfter'],
  ),
  description:
    '公开 AI 网关配额超限（HTTP 429）错误的稳定字段：code 为三个配额码之一，retryAfter 为 1–60 秒；完整信封按 OpenAI/Anthropic 协议。',
};
