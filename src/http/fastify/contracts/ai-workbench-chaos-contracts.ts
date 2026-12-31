/*
 * 混沌自检 3 条只读路由的契约（Phase 4 批 3）：
 * - 全部挂在 `/api/v1/ai-workbench` 前缀下、GET + risk=read，经工作台前缀能力声明例外逐条
 *   精确登记（不设通配）；Cookie-only（policy.ts 逐条登记）、no-store；
 * - 入参 schema 与工具分发共用 TOOL_INPUT_SCHEMAS（封闭对象、正整数编号）；响应为显式字段
 *   白名单（封闭对象），与工具投影逐键一致；
 * - 纯常量，不 import Fastify/db/service/环境。
 */
import {
  TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS,
  TOOL_OPERATIONS,
  type ToolName,
} from '../../../modules/ai-workbench/tools/schemas.js';
import {
  CHAOS_TOOL_NAMES,
  type ChaosToolName,
} from '../../../modules/ai-workbench/forensics/chaos-tool-names.js';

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

const CHAOS_TARGET = obj({ kind: str(), id: num(), name: str() }, ['kind', 'id', 'name']);
const CHAOS_ERROR = obj({ step: str(), errorCode: str(), httpStatus: num(), message: str() }, [
  'step',
  'errorCode',
  'httpStatus',
  'message',
]);
const CHAOS_IMPROVEMENT = obj({ improvementCode: str(), message: str() }, [
  'improvementCode',
  'message',
]);
const CHAOS_BASE_FIELDS: Schema = {
  ok: bool(),
  summary: str(),
  target: CHAOS_TARGET,
  checkedAt: str(),
  latencyMs: num(),
  errors: arrayOf(CHAOS_ERROR),
  improvements: arrayOf(CHAOS_IMPROVEMENT),
  notes: arrayOf(str()),
};
const CHAOS_BASE_REQUIRED = [
  'ok',
  'summary',
  'target',
  'checkedAt',
  'latencyMs',
  'errors',
  'improvements',
  'notes',
];
const chaosResponse = (extra: Schema, extraRequired: string[]): Schema =>
  obj({ ...CHAOS_BASE_FIELDS, ...extra }, [...CHAOS_BASE_REQUIRED, ...extraRequired]);

const SUBSCRIPTION_RESPONSE = chaosResponse(
  {
    snapshotPresent: bool(),
    recentFailure: bool(),
    memberCount: num(),
    enabledMemberCount: num(),
    scenarios: arrayOf(
      obj(
        {
          scene: str(),
          passed: bool(),
          cacheState: str(),
          engineCalls: num(),
          fallbackUsed: bool(),
        },
        ['scene', 'passed', 'cacheState', 'engineCalls', 'fallbackUsed'],
      ),
    ),
  },
  ['snapshotPresent', 'recentFailure', 'memberCount', 'enabledMemberCount', 'scenarios'],
);

const AI_RESPONSE = chaosResponse(
  {
    placeholderMode: bool(),
    candidateCount: num(),
    usableCandidateCount: num(),
    backupCandidate: bool(),
    backupSlot: bool(),
    scenarios: arrayOf(
      obj(
        {
          scene: str(),
          passed: bool(),
          attempts: num(),
          failoverCount: num(),
          slotFailures: num(),
          cooldowns: num(),
        },
        ['scene', 'passed', 'attempts', 'failoverCount', 'slotFailures', 'cooldowns'],
      ),
    ),
  },
  [
    'placeholderMode',
    'candidateCount',
    'usableCandidateCount',
    'backupCandidate',
    'backupSlot',
    'scenarios',
  ],
);

const NOTIFICATION_RESPONSE = chaosResponse(
  {
    channelType: str(),
    enabled: bool(),
    scenarios: arrayOf(
      obj({ scene: str(), passed: bool(), attempts: num(), result: str() }, [
        'scene',
        'passed',
        'attempts',
        'result',
      ]),
    ),
  },
  ['channelType', 'enabled', 'scenarios'],
);

/** 3 条混沌自检只读路由的专属理由（01 §4.9-l；≤120 字、无地址/路径）。 */
export const CHAOS_AI_REASON =
  '只读演练：进程内沙箱驱动真实兜底代码，故障由桩注入，不修改配置、不真实出站、不读取真实凭据';

const QUERY_NAME: Record<ChaosToolName, string> = {
  drill_subscription_fallback: 'AiWorkbenchChaosSubscriptionQuery',
  drill_ai_failover: 'AiWorkbenchChaosAiFailoverQuery',
  drill_notification_retry: 'AiWorkbenchChaosNotificationRetryQuery',
};
const RESPONSE_NAME: Record<ChaosToolName, string> = {
  drill_subscription_fallback: 'AiWorkbenchChaosSubscriptionResponse',
  drill_ai_failover: 'AiWorkbenchChaosAiFailoverResponse',
  drill_notification_retry: 'AiWorkbenchChaosNotificationRetryResponse',
};
const SUMMARY: Record<ChaosToolName, string> = {
  drill_subscription_fallback: '订阅快照回退混沌自检（5 场景沙箱演练 / 只读评估）',
  drill_ai_failover: 'AI 故障转移混沌自检（4 场景沙箱演练 / 只读评估）',
  drill_notification_retry: '通知重试混沌自检（4 场景沙箱演练 / 只读评估）',
};

export const AI_WORKBENCH_CHAOS_ROUTES = Object.freeze(
  CHAOS_TOOL_NAMES.map((tool) => {
    const operation = TOOL_OPERATIONS[tool as ToolName];
    return {
      method: 'GET',
      path: operation.path,
      operationId: operation.operationId,
      ai: {
        tool,
        description: TOOL_DESCRIPTIONS[tool as ToolName],
        risk: 'read' as const,
        inputSchema: TOOL_INPUT_SCHEMAS[tool as ToolName],
      },
      aiReason: CHAOS_AI_REASON,
      summary: SUMMARY[tool],
      query: QUERY_NAME[tool],
      success: { status: 200, schema: RESPONSE_NAME[tool] },
      errors: [401, 403, 405, 422, 500],
    };
  }),
);

export const AI_WORKBENCH_CHAOS_SCHEMAS: Record<string, Schema> = {
  AiWorkbenchChaosSubscriptionQuery: TOOL_INPUT_SCHEMAS.drill_subscription_fallback,
  AiWorkbenchChaosAiFailoverQuery: TOOL_INPUT_SCHEMAS.drill_ai_failover,
  AiWorkbenchChaosNotificationRetryQuery: TOOL_INPUT_SCHEMAS.drill_notification_retry,
  AiWorkbenchChaosSubscriptionResponse: dataResponse(SUBSCRIPTION_RESPONSE),
  AiWorkbenchChaosAiFailoverResponse: dataResponse(AI_RESPONSE),
  AiWorkbenchChaosNotificationRetryResponse: dataResponse(NOTIFICATION_RESPONSE),
};
