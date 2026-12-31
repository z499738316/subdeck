/*
 * 跨对象多步编排计划端点契约（Phase 4 批 6，01 §4.3 / §4.8 / §6）：
 * - GET  /api/v1/ai-workbench/runs/:id/plan（计划视图 PlanView，封闭字段，不返回 payload/diff/快照）
 * - POST /api/v1/ai-workbench/runs/:id/plan/approve（整体确认；confirm 严格布尔 true，非布尔值由
 *   服务层返回 422 explicit_confirmation_required，请求体封闭）
 * 均为 Cookie-only（policy.ts 逐条登记）、no-store、config.ai:false + 逐条理由；
 * 纯常量，不 import Fastify / db / 环境。
 */
type Schema = Record<string, unknown>;
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const bool = (): Schema => ({ type: 'boolean' });
const nullable = (type: string): Schema => ({ type: [type, 'null'] });
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});

const PROPOSAL_STATUS_ENUM = [
  'pending',
  'awaiting_approval',
  'executing',
  'completed',
  'failed',
  'rejected',
  'cancelled',
];
const PROPOSAL_KIND_ENUM = ['create', 'update', 'delete', 'toggle', 'merge', 'batch', 'config'];
const PLAN_STATUS_ENUM = ['pending', 'partial', 'executing', 'stopped', 'completed', 'cancelled'];

const PLAN_STEP_VIEW = obj(
  {
    stepNo: int({ minimum: 1 }),
    proposalId: int({ minimum: 1 }),
    number: str(),
    toolName: str(),
    title: str(),
    status: { type: 'string', enum: PROPOSAL_STATUS_ENUM },
    statusLabel: str(),
    kind: { type: 'string', enum: PROPOSAL_KIND_ENUM },
    risk: { type: 'string', enum: ['read', 'write', 'delete'] },
    elevated: bool(),
    requiresConfirm: bool(),
    hasRefs: bool(),
    dependsOnStep: nullable('integer'),
    dryRunDeferred: bool(),
    retryable: bool(),
    summary: str(),
  },
  [
    'stepNo',
    'proposalId',
    'number',
    'toolName',
    'title',
    'status',
    'statusLabel',
    'kind',
    'risk',
    'elevated',
    'requiresConfirm',
    'hasRefs',
    'dependsOnStep',
    'dryRunDeferred',
    'retryable',
    'summary',
  ],
);

export const AI_WORKBENCH_PLAN_VIEW = obj(
  {
    runId: int({ minimum: 1 }),
    seq: int({ minimum: 1 }),
    status: { type: 'string', enum: PLAN_STATUS_ENUM },
    statusLabel: str(),
    stepCount: int({ minimum: 0 }),
    executedCount: int({ minimum: 0 }),
    steps: { type: 'array', items: PLAN_STEP_VIEW },
    canApproveAll: bool(),
    blockedReason: nullable('string'),
    retryableStep: nullable('integer'),
  },
  ['runId', 'seq', 'status', 'statusLabel', 'stepCount', 'executedCount', 'steps', 'canApproveAll'],
);

export const AI_WORKBENCH_PLAN_RESPONSE = obj({ data: AI_WORKBENCH_PLAN_VIEW }, ['data']);

/**
 * 整体确认请求体：confirm 仅接受标量（boolean / string / number / null）以让服务层对
 * 非严格布尔值统一返回 422 explicit_confirmation_required；未知键由关闭对象拒绝（422）。
 */
export const AI_WORKBENCH_PLAN_APPROVE_REQUEST = obj({
  confirm: {
    anyOf: [{ type: 'boolean' }, { type: 'string' }, { type: 'number' }, { type: 'null' }],
  },
});

export const PLAN_AI_REASONS = Object.freeze({
  get: '敏感：工作台自身管理面，计划与步骤状态用于批量执行判断',
  approve: '敏感：可按顺序推进多张提案并触发写执行，不暴露给模型上下文',
});

export const AI_WORKBENCH_PLAN_ROUTES = Object.freeze([
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/runs/:id/plan',
    operationId: 'aiWorkbenchRunPlanGet',
    ai: false,
    aiReason: PLAN_AI_REASONS.get,
    summary: '运行的计划视图（有序步骤、派生状态与可否整体确认）',
    query: 'EmptyQuery',
    params: 'AiWorkbenchIdParams',
    success: { status: 200, schema: 'AiWorkbenchPlanResponse' },
    errors: [401, 403, 404, 405, 422, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/ai-workbench/runs/:id/plan/approve',
    operationId: 'aiWorkbenchRunPlanApprove',
    ai: false,
    aiReason: PLAN_AI_REASONS.approve,
    summary: '整体确认计划并同步按顺序执行待处理步骤（confirm 严格布尔）',
    query: 'EmptyQuery',
    params: 'AiWorkbenchIdParams',
    body: 'AiWorkbenchPlanApproveRequest',
    success: { status: 200, schema: 'AiWorkbenchPlanResponse' },
    errors: [401, 403, 404, 405, 409, 413, 415, 422, 429, 500],
  },
]);

export const AI_WORKBENCH_PLAN_SCHEMAS = {
  AiWorkbenchPlanStepView: PLAN_STEP_VIEW,
  AiWorkbenchPlanView: AI_WORKBENCH_PLAN_VIEW,
  AiWorkbenchPlanResponse: AI_WORKBENCH_PLAN_RESPONSE,
  AiWorkbenchPlanApproveRequest: AI_WORKBENCH_PLAN_APPROVE_REQUEST,
};
