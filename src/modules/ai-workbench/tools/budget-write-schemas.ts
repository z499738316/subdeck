/*
 * 预算管家 4 个非路由写提案能力声明（Phase 4 批 4，01 §4.9-a/b / 06-decision-02 一）：
 * - 全部 source='tool'（结构位置推导）、risk=write、elevated=true，默认停用 + 无角色可达；
 * - 入参形态适配既有写校验器（无 float / null）：嵌套对象与数组一律放 body，顶层仅标量；
 * - 密钥限额 budget/quota 与角色预算清除语义由 dryRun 复核，schema 同样封闭；
 * - 入参属性名与描述避开入参黑名单与敏感词（用量单位写作「用量」）。
 */
import {
  AI_AGGREGATE_MODES,
  AI_AGGREGATE_TARGET_TYPES,
} from '../../../shared/ai/aggregate-targets.js';

type Schema = Record<string, unknown>;
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const bool = (extra: Schema = {}): Schema => ({ type: 'boolean', ...extra });
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const NUMERIC_ID = int({ minimum: 1, maximum: 999_999_999_999, description: '对象编号，正整数' });
const EXPECTED_REVISION = int({ minimum: 1, description: '期望版本号，正整数（可选）' });
const DAILY_TOKENS = int({
  minimum: 0,
  maximum: 1_000_000_000_000,
  description: '每日用量上限（整数，0 表示零额度）',
});
const MONTHLY_TOKENS = int({
  minimum: 0,
  maximum: 1_000_000_000_000,
  description: '每月用量上限（整数，0 表示零额度）',
});
const DAILY_COST = int({
  minimum: 0,
  maximum: 1_000_000_000,
  description: '每日估算费用上限（整数元，0 表示零额度）',
});
const MONTHLY_COST = int({
  minimum: 0,
  maximum: 1_000_000_000,
  description: '每月估算费用上限（整数元，0 表示零额度）',
});
const SOFT_PERCENT = int({ minimum: 50, maximum: 95, description: '软阈值百分比（50 到 95）' });
const HARD_ACTION = {
  type: 'string',
  enum: ['reject', 'warn'],
  description: '硬限额动作：reject 拦截、warn 仅告警',
};

export const BUDGET_WRITE_TOOL_NAMES = Object.freeze([
  'update_aggregate_key_limits',
  'toggle_aggregate_key',
  'update_aggregate_routing',
  'update_role_budget',
] as const);
export type BudgetWriteToolName = (typeof BUDGET_WRITE_TOOL_NAMES)[number];

export interface BudgetWriteToolOperation {
  method: 'POST';
  path: string;
  operationId: string;
  risk: 'write';
  elevated: true;
  source: 'tool';
}

export interface BudgetWriteToolMeta {
  kind: 'config' | 'toggle' | 'update';
  titleVerb: string;
}

export const BUDGET_WRITE_TOOL_META: Readonly<Record<BudgetWriteToolName, BudgetWriteToolMeta>> =
  Object.freeze({
    update_aggregate_key_limits: { kind: 'config', titleVerb: '调整密钥限额' },
    toggle_aggregate_key: { kind: 'toggle', titleVerb: '启停访问密钥' },
    update_aggregate_routing: { kind: 'update', titleVerb: '调整路由' },
    update_role_budget: { kind: 'config', titleVerb: '调整角色预算' },
  });

export const BUDGET_WRITE_TOOL_OPERATIONS: Readonly<
  Record<BudgetWriteToolName, BudgetWriteToolOperation>
> = Object.freeze({
  update_aggregate_key_limits: {
    method: 'POST',
    path: 'tool:budget/key-limits',
    operationId: 'aiWorkbenchToolBudgetKeyLimits',
    risk: 'write',
    elevated: true,
    source: 'tool',
  },
  toggle_aggregate_key: {
    method: 'POST',
    path: 'tool:budget/key-toggle',
    operationId: 'aiWorkbenchToolBudgetKeyToggle',
    risk: 'write',
    elevated: true,
    source: 'tool',
  },
  update_aggregate_routing: {
    method: 'POST',
    path: 'tool:budget/aggregate-routing',
    operationId: 'aiWorkbenchToolBudgetAggregateRouting',
    risk: 'write',
    elevated: true,
    source: 'tool',
  },
  update_role_budget: {
    method: 'POST',
    path: 'tool:budget/role-budget',
    operationId: 'aiWorkbenchToolBudgetRoleBudget',
    risk: 'write',
    elevated: true,
    source: 'tool',
  },
});

const BUDGET_OBJECT = obj(
  {
    enabled: bool({ description: '是否启用密钥限额' }),
    dailyTokens: DAILY_TOKENS,
    monthlyTokens: MONTHLY_TOKENS,
    dailyCost: DAILY_COST,
    monthlyCost: MONTHLY_COST,
    softPercent: SOFT_PERCENT,
    hardAction: HARD_ACTION,
  },
  ['enabled'],
);

const QUOTA_OBJECT = obj(
  {
    enabled: bool({ description: '是否启用密钥配额' }),
    rpm: int({ minimum: 1, maximum: 10_000, description: '每分钟请求数上限' }),
    tpm: int({ minimum: 1, maximum: 100_000_000, description: '每分钟用量上限' }),
    concurrency: int({ minimum: 1, maximum: 1_000, description: '并发请求上限' }),
  },
  ['enabled'],
);

const ROUTING_TARGET = obj(
  {
    resourceId: int({ minimum: 1, maximum: 999_999_999_999, description: '模型资源编号，正整数' }),
    model: str({ minLength: 1, maxLength: 200, description: '上游模型名' }),
    type: {
      type: 'string',
      enum: [...AI_AGGREGATE_TARGET_TYPES],
      description: '模型类型枚举',
    },
    mapping: str({ minLength: 1, maxLength: 200, description: '对外名（客户端模型名）' }),
    priority: int({ minimum: 1, maximum: 100, description: '优先级 1 到 100（可选）' }),
    weight: int({ minimum: 1, maximum: 100, description: '权重 1 到 100（可选）' }),
  },
  ['resourceId', 'model', 'type', 'mapping'],
);

export const BUDGET_WRITE_TOOL_INPUT_SCHEMAS: Readonly<Record<BudgetWriteToolName, Schema>> =
  Object.freeze({
    update_aggregate_key_limits: obj(
      {
        aggregateId: NUMERIC_ID,
        accessId: int({
          minimum: 1,
          maximum: 999_999_999_999,
          description: '访问密钥编号，正整数',
        }),
        expectedRevision: EXPECTED_REVISION,
        body: obj(
          {
            budget: BUDGET_OBJECT,
            quota: QUOTA_OBJECT,
          },
          [],
        ),
      },
      ['aggregateId', 'accessId', 'body'],
    ),
    toggle_aggregate_key: obj(
      {
        aggregateId: NUMERIC_ID,
        accessId: int({
          minimum: 1,
          maximum: 999_999_999_999,
          description: '访问密钥编号，正整数',
        }),
        enabled: bool({ description: '目标启用状态' }),
        expectedRevision: EXPECTED_REVISION,
      },
      ['aggregateId', 'accessId', 'enabled'],
    ),
    update_aggregate_routing: obj(
      {
        aggregateId: NUMERIC_ID,
        expectedRevision: EXPECTED_REVISION,
        body: obj(
          {
            mode: {
              type: 'string',
              enum: [...AI_AGGREGATE_MODES],
              description: '路由模式：primary_backup 主备、regular 常规',
            },
            targets: {
              type: 'array',
              minItems: 1,
              maxItems: 100,
              items: ROUTING_TARGET,
              description: '完整目标列表（1 到 100 项，完整替换）',
            },
          },
          ['mode', 'targets'],
        ),
      },
      ['aggregateId', 'body'],
    ),
    update_role_budget: obj(
      {
        agentId: int({
          minimum: 1,
          maximum: 999_999_999_999,
          description: '工作台角色编号，正整数',
        }),
        expectedRevision: EXPECTED_REVISION,
        body: obj({
          dailyTokens: int({
            minimum: 0,
            maximum: 1_000_000_000,
            description: '每日用量上限（整数，0 表示零额度）',
          }),
          monthlyTokens: int({
            minimum: 0,
            maximum: 1_000_000_000,
            description: '每月用量上限（整数，0 表示零额度）',
          }),
          clearDaily: bool({ description: '清除每日用量上限' }),
          clearMonthly: bool({ description: '清除每月用量上限' }),
        }),
      },
      ['agentId', 'body'],
    ),
  });

export const BUDGET_WRITE_TOOL_DESCRIPTIONS: Readonly<Record<BudgetWriteToolName, string>> =
  Object.freeze({
    update_aggregate_key_limits:
      '生成调整 AI 聚合访问密钥用量限额与配额的提案（高危：影响网关拦截；需二次确认）；只调整预算与配额，不修改名称与密钥值',
    toggle_aggregate_key:
      '生成启用或停用 AI 聚合某个访问密钥的提案（高危：停用后该密钥立即不可用；需二次确认）；不轮换、不删除密钥',
    update_aggregate_routing:
      '生成调整 AI 聚合路由模式与目标列表的提案（高危：影响流量走向；需二次确认）；targets 为完整替换，须由管理员提供当前完整目标列表，不触达上游',
    update_role_budget:
      '生成设置或清除工作台角色每日与每月用量上限的提案（高危：影响运行准入；需二次确认）；只影响之后的新运行，不改角色提示词与工具策略',
  });

export function isBudgetWriteToolName(value: unknown): value is BudgetWriteToolName {
  return (
    typeof value === 'string' && (BUDGET_WRITE_TOOL_NAMES as readonly string[]).includes(value)
  );
}

/**
 * 提案 payload 归一（仅本批 4 件）：顶层可选 expectedRevision 省略时补 null，
 * 使落库 payload 键集合与能力 input_schema.properties 相等（执行链 assertPayloadShape 锁定）；
 * 不改变任何既有写工具。
 */
export function normalizeBudgetWritePayload(
  toolName: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (!isBudgetWriteToolName(toolName)) return args;
  if (Object.hasOwn(args, 'expectedRevision')) return args;
  return { ...args, expectedRevision: null };
}
