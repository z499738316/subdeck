/*
 * 跨对象多步编排写工具声明（Phase 4 批 6）：非路由来源（source='tool'）的 `propose_plan`。
 * - 本身不落提案行（一次调用产出 2–8 张步骤提案）；入参封闭且全部嵌套在 body 下；
 * - steps[].toolName 为封闭枚举：允许的计划步骤工具白名单 + 删除类工具名（删除类由域层
 *   返回固定拒绝文案「计划步骤不能包含删除类操作，请单独确认」，其余非白名单写工具被拒）；
 * - argsJson / refsJson 为封闭 JSON 字符串（服务端 JSON.parse 后逐层校验），按步骤工具自身
 *   入参 schema 复用同一 validateWriteArgs，不另写一套校验；
 * - 描述面向站长、不含内部路径、敏感词与地址样式。
 */
type Schema = Record<string, unknown>;
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });

export type PlanWriteToolName = 'propose_plan';

export const PLAN_WRITE_TOOL_NAMES: readonly PlanWriteToolName[] = Object.freeze(['propose_plan']);

export const PLAN_WRITE_TOOL_OPERATIONS: Readonly<
  Record<
    PlanWriteToolName,
    {
      method: 'PUT';
      path: string;
      operationId: string;
      risk: 'write';
      elevated: boolean;
      source: 'tool';
    }
  >
> = Object.freeze({
  propose_plan: {
    method: 'PUT',
    path: 'tool:plan/propose',
    operationId: 'aiWorkbenchToolPlanPropose',
    risk: 'write',
    elevated: true,
    source: 'tool',
  },
});

/** 计划步骤工具白名单（编译期常量，本批恰 17 件；排除全部删除类、回滚、预算与 remove_tvbox_sites）。 */
export const PLAN_STEP_TOOLS = Object.freeze([
  'create_resource',
  'update_resource',
  'update_subscription',
  'toggle_aggregate',
  'toggle_subscription',
  'create_monitor',
  'update_monitor',
  'toggle_monitor',
  'create_maintenance_window',
  'create_status_event',
  'create_trigger',
  'update_trigger',
  'create_digest_trigger',
  'create_output',
  'update_output',
  'merge_tvbox_sites',
  'adopt_output_draft',
] as const);
export type PlanStepTool = (typeof PLAN_STEP_TOOLS)[number];

/** 删除类工具名（编译期常量，与写声明 risk=delete 对齐）：即使能力行被改库，也按删除类固定文案拒绝。 */
export const PLAN_DELETE_TOOL_NAMES: readonly string[] = Object.freeze([
  'delete_resource',
  'delete_aggregate',
  'delete_subscription',
  'delete_trigger',
  'delete_output',
  'remove_tvbox_sites',
]);

/** toolName 封闭枚举：白名单 17 件 + 删除类工具名（供域层返回固定删除文案）。 */
export const PLAN_TOOL_NAME_ENUM: readonly string[] = Object.freeze([
  ...PLAN_STEP_TOOLS,
  ...PLAN_DELETE_TOOL_NAMES.filter(
    (name) => !(PLAN_STEP_TOOLS as readonly string[]).includes(name),
  ),
]);

const STEP_INPUT_SCHEMA: Schema = {
  type: 'object',
  properties: {
    toolName: {
      type: 'string',
      enum: [...PLAN_TOOL_NAME_ENUM],
      description: '步骤工具名（仅允许计划白名单内的写工具）',
    },
    argsJson: str({
      maxLength: 65536,
      description: '该步骤工具的完整入参 JSON 对象文本，最多 65536 字',
    }),
    refsJson: str({
      maxLength: 2048,
      description: '跨步引用声明 JSON 对象文本（可选，最多 2048 字）',
    }),
  },
  required: ['toolName', 'argsJson'],
  additionalProperties: false,
};

const PLAN_BODY_SCHEMA: Schema = {
  type: 'object',
  properties: {
    goal: str({
      minLength: 1,
      maxLength: 200,
      description: '本次编排目标，去首尾空白后 1 到 200 字',
    }),
    steps: {
      type: 'array',
      maxItems: 8,
      items: STEP_INPUT_SCHEMA,
      description: '有序步骤列表（2 到 8 步）',
    },
  },
  required: ['goal', 'steps'],
  additionalProperties: false,
};

export const PLAN_WRITE_TOOL_INPUT_SCHEMAS: Readonly<Record<PlanWriteToolName, Schema>> =
  Object.freeze({
    propose_plan: {
      type: 'object',
      properties: { body: PLAN_BODY_SCHEMA },
      required: ['body'],
      additionalProperties: false,
    },
  });

export const PLAN_WRITE_TOOL_DESCRIPTIONS: Readonly<Record<PlanWriteToolName, string>> =
  Object.freeze({
    propose_plan:
      '生成一次有序的多步配置变更计划（2 到 8 步）：每步仍是一张待管理员确认的提案，可按顺序逐步确认或整体确认；删除类操作不能进入计划，跨步引用仅支持服务端白名单',
  });

export function isPlanWriteToolName(value: unknown): value is PlanWriteToolName {
  return value === 'propose_plan';
}
