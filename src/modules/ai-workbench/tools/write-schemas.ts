/*
 * 写能力声明契约（Phase 1 批次 3 首批 14 条 + Phase 2 批次 1 触发器 4 条非路由工具）：
 * - 身份（method/path/operationId）只用于声明与机器锁定（MIN-2 扩展）；运行时取能力表行；
 * - risk=elevated 按批次 1 门禁语义：risk=write 且 elevated=true 表示高危（删除类 risk=delete 天然高危）；
 * - 入参 schema 封闭；请求体字段收窄到无害子集（T12-04）；确认形参（confirmName 等）不入（T13-06）；
 * - create_monitor / toggle_monitor / create_maintenance_window / create_status_event / toggle_aggregate /
 *   update_aggregate_budget 标 elevated（助理裁决 3）；update_resource 标 elevated（01 §4.3）；
 * - source 由声明的结构位置推导：路由承载的 14 条为 'route'，触发器四条（无独立写端点、
 *   只经提案执行链调用服务层）为 'tool'（N1 裁决；声明对象不含 source 键，T1-03）。
 *   既有 14 条的身份与派生字段（tool/description/risk/elevated/inputSchema/method/path/
 *   operationId）本批零变化（T1-07 存量声明零漂移）。
 */
import {
  TRIGGER_WRITE_TOOL_INPUT_SCHEMAS,
  TRIGGER_WRITE_TOOL_NAMES,
  TRIGGER_WRITE_TOOL_OPERATIONS,
  TRIGGER_WRITE_TOOL_DESCRIPTIONS,
} from './trigger-write-schemas.js';
import {
  OUTPUT_WRITE_TOOL_DESCRIPTIONS,
  OUTPUT_WRITE_TOOL_INPUT_SCHEMAS,
  OUTPUT_WRITE_TOOL_NAMES,
  OUTPUT_WRITE_TOOL_OPERATIONS,
} from './output-write-schemas.js';
import {
  CONFIG_WRITE_TOOL_DESCRIPTIONS,
  CONFIG_WRITE_TOOL_INPUT_SCHEMAS,
  CONFIG_WRITE_TOOL_NAMES,
  CONFIG_WRITE_TOOL_OPERATIONS,
} from './config-write-schemas.js';
import {
  BUDGET_WRITE_TOOL_DESCRIPTIONS,
  BUDGET_WRITE_TOOL_INPUT_SCHEMAS,
  BUDGET_WRITE_TOOL_NAMES,
  BUDGET_WRITE_TOOL_OPERATIONS,
} from './budget-write-schemas.js';
import {
  TVBOX_WRITE_TOOL_DESCRIPTIONS,
  TVBOX_WRITE_TOOL_INPUT_SCHEMAS,
  TVBOX_WRITE_TOOL_NAMES,
  TVBOX_WRITE_TOOL_OPERATIONS,
} from './tvbox-write-schemas.js';
import {
  ADOPT_DRAFT_TOOL_DESCRIPTIONS,
  ADOPT_DRAFT_TOOL_INPUT_SCHEMAS,
  ADOPT_DRAFT_TOOL_NAMES,
  ADOPT_DRAFT_TOOL_OPERATIONS,
} from './adopt-write-schemas.js';
import {
  PLAN_WRITE_TOOL_DESCRIPTIONS,
  PLAN_WRITE_TOOL_INPUT_SCHEMAS,
  PLAN_WRITE_TOOL_NAMES,
  PLAN_WRITE_TOOL_OPERATIONS,
} from './plan-write-schemas.js';

const ROUTING_WRITE_TOOL_NAMES = [
  'create_resource',
  'update_resource',
  'delete_resource',
  'toggle_aggregate',
  'delete_aggregate',
  'update_aggregate_budget',
  'update_subscription',
  'toggle_subscription',
  'delete_subscription',
  'create_monitor',
  'update_monitor',
  'toggle_monitor',
  'create_maintenance_window',
  'create_status_event',
] as const;
/**
 * 写 / 删除能力全量清单：路由承载 14 条 + 非路由（触发器）5 条（批次 3 加
 * create_digest_trigger）+ 非路由（产出）4 条（Phase 3 批次 1）= 23（机器锁定口径）。
 * list_triggers / list_outputs 为只读特例，不在本清单（在 TOOL_NAMES 只读清单，
 * 落库默认停用由 registry 特例决定）。
 */
export const WRITE_TOOL_NAMES = Object.freeze([
  ...ROUTING_WRITE_TOOL_NAMES,
  ...TRIGGER_WRITE_TOOL_NAMES,
  ...OUTPUT_WRITE_TOOL_NAMES,
  ...CONFIG_WRITE_TOOL_NAMES,
  ...BUDGET_WRITE_TOOL_NAMES,
  ...TVBOX_WRITE_TOOL_NAMES,
  ...ADOPT_DRAFT_TOOL_NAMES,
  ...PLAN_WRITE_TOOL_NAMES,
] as const);
export type WriteToolName = (typeof WRITE_TOOL_NAMES)[number];

export interface WriteToolOperation {
  method: 'POST' | 'PUT' | 'DELETE';
  path: string;
  operationId: string;
  risk: 'write' | 'delete';
  elevated: boolean;
  /** 声明来源（结构位置推导）：路由承载 'route'；非路由写提案工具 'tool'。 */
  source: 'route' | 'tool';
}

const ROUTING_WRITE_TOOL_OPERATIONS: Readonly<
  Record<(typeof ROUTING_WRITE_TOOL_NAMES)[number], WriteToolOperation>
> = Object.freeze({
  create_resource: {
    method: 'POST',
    path: '/api/v1/resources',
    operationId: 'resourcesCreate',
    risk: 'write',
    elevated: false,
    source: 'route',
  },
  update_resource: {
    method: 'PUT',
    path: '/api/v1/resources/:id',
    operationId: 'resourcesUpdate',
    risk: 'write',
    elevated: true,
    source: 'route',
  },
  delete_resource: {
    method: 'DELETE',
    path: '/api/v1/resources/:id',
    operationId: 'resourcesDelete',
    risk: 'delete',
    elevated: false,
    source: 'route',
  },
  toggle_aggregate: {
    method: 'PUT',
    path: '/api/v1/aggregates/:id/enabled',
    operationId: 'aggregateSetEnabled',
    risk: 'write',
    elevated: true,
    source: 'route',
  },
  delete_aggregate: {
    method: 'DELETE',
    path: '/api/v1/aggregates/:id',
    operationId: 'aggregateDelete',
    risk: 'delete',
    elevated: false,
    source: 'route',
  },
  update_aggregate_budget: {
    method: 'PUT',
    path: '/api/v1/aggregates/:id/ai-budget',
    operationId: 'aggregateAiBudgetUpdate',
    risk: 'write',
    elevated: true,
    source: 'route',
  },
  update_subscription: {
    method: 'PUT',
    path: '/api/v1/subscriptions/:id',
    operationId: 'subscriptionsUpdate',
    risk: 'write',
    elevated: false,
    source: 'route',
  },
  toggle_subscription: {
    method: 'PUT',
    path: '/api/v1/subscriptions/:id/enabled',
    operationId: 'subscriptionsSetEnabled',
    risk: 'write',
    elevated: true,
    source: 'route',
  },
  delete_subscription: {
    method: 'DELETE',
    path: '/api/v1/subscriptions/:id',
    operationId: 'subscriptionsDelete',
    risk: 'delete',
    elevated: false,
    source: 'route',
  },
  create_monitor: {
    method: 'POST',
    path: '/api/v1/monitors',
    operationId: 'monitorsCreate',
    risk: 'write',
    elevated: true,
    source: 'route',
  },
  update_monitor: {
    method: 'PUT',
    path: '/api/v1/monitors/:id',
    operationId: 'monitorsUpdate',
    risk: 'write',
    elevated: false,
    source: 'route',
  },
  toggle_monitor: {
    method: 'PUT',
    path: '/api/v1/monitors/:id/enabled',
    operationId: 'monitorsEnabled',
    risk: 'write',
    elevated: true,
    source: 'route',
  },
  create_maintenance_window: {
    method: 'POST',
    path: '/api/v1/monitor-maintenance-windows',
    operationId: 'maintenanceCreate',
    risk: 'write',
    elevated: true,
    source: 'route',
  },
  create_status_event: {
    method: 'POST',
    path: '/api/v1/status-page-events',
    operationId: 'statusEventsCreate',
    risk: 'write',
    elevated: true,
    source: 'route',
  },
});

export const WRITE_TOOL_OPERATIONS: Readonly<Record<WriteToolName, WriteToolOperation>> =
  Object.freeze({
    ...ROUTING_WRITE_TOOL_OPERATIONS,
    ...TRIGGER_WRITE_TOOL_OPERATIONS,
    ...OUTPUT_WRITE_TOOL_OPERATIONS,
    ...CONFIG_WRITE_TOOL_OPERATIONS,
    ...BUDGET_WRITE_TOOL_OPERATIONS,
    ...TVBOX_WRITE_TOOL_OPERATIONS,
    ...ADOPT_DRAFT_TOOL_OPERATIONS,
    ...PLAN_WRITE_TOOL_OPERATIONS,
  });

type Schema = Record<string, unknown>;
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const bool = (): Schema => ({ type: 'boolean' });
/** 数值型 id：与批次 2 NUMERIC_ID 同域（路径参数维持强类型禁字符集，T12-02）。 */
const NUMERIC_ID = int({ minimum: 1, maximum: 999_999_999_999 });
const SAFE_ID = str({ minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9_:-]+$' });
const TEXT_200 = str({ maxLength: 200 });
const TEXT_2000 = str({ maxLength: 2000 });
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

/** 请求体 schema（body 键）；字段集合 = 01 §4.3 的无害子集。 */
const ROUTING_WRITE_TOOL_INPUT_SCHEMAS: Record<string, Schema> = Object.freeze({
  create_resource: obj({
    // P1-2：ruleType 与路由契约 RESOURCE_CREATE 同命名（归一层 rule_type 兼容读取不作为
    // 能力入参口径）；字段集为契约的无害子集（name/description/interval 上限收窄）。
    body: obj(
      {
        name: str({ maxLength: 80 }),
        kind: {
          type: 'string',
          enum: ['rules', 'tvbox_json', 'legado_book_source', 'opml', 'raw'],
        },
        description: str({ maxLength: 500 }),
        enabled: bool(),
        interval: int({ minimum: 60, maximum: 2_592_000 }),
        ruleType: { type: 'string', enum: ['proxy', 'replace', 'toc'] },
      },
      ['name', 'kind'],
    ),
  }),
  update_resource: obj({
    id: NUMERIC_ID,
    expectedRevision: int({ minimum: 1 }),
    body: obj({
      name: TEXT_200,
      description: TEXT_2000,
      enabled: bool(),
      interval: int({ minimum: 1, maximum: 10080 }),
    }),
  }),
  delete_resource: obj({ id: NUMERIC_ID, expectedRevision: int({ minimum: 1 }) }, [
    'id',
    'expectedRevision',
  ]),
  toggle_aggregate: obj(
    { id: NUMERIC_ID, expectedRevision: int({ minimum: 1 }), enabled: bool() },
    ['id', 'expectedRevision', 'enabled'],
  ),
  delete_aggregate: obj({ id: NUMERIC_ID, expectedRevision: int({ minimum: 1 }) }, [
    'id',
    'expectedRevision',
  ]),
  update_aggregate_budget: obj({
    id: NUMERIC_ID,
    body: obj(
      {
        budget: obj({
          enabled: bool(),
          dailyTokens: int({ minimum: 0, maximum: 1_000_000_000 }),
          monthlyTokens: int({ minimum: 0, maximum: 1_000_000_000 }),
          dailyCost: int({ minimum: 0, maximum: 100_000_000 }),
          monthlyCost: int({ minimum: 0, maximum: 100_000_000 }),
          softPercent: int({ minimum: 1, maximum: 100 }),
          hardAction: { type: 'string', enum: ['reject', 'warn'] },
        }),
      },
      ['budget'],
    ),
  }),
  // P1-2：与路由契约 SUBSCRIPTION_UPDATE / 服务读键（readText 'remark'、readStringArray 'tag'）
  // 同命名同类型；tags 无实现、mergeStrategy 无契约对应，移除（无害子集收窄）。
  update_subscription: obj({
    id: SAFE_ID,
    body: obj({
      remark: str({ maxLength: 2000 }),
      tag: { type: 'array', maxItems: 100, items: str({ maxLength: 200 }) },
    }),
  }),
  toggle_subscription: obj({ id: SAFE_ID, enabled: bool() }, ['id', 'enabled']),
  delete_subscription: obj({ id: SAFE_ID }, ['id']),
  // P1-2：与路由契约 B4_MONITOR_CREATE / B4_MONITOR_UPDATE 同命名（camelCase）：
  // name ≤32 / group ≤20 / target ≤2000 / expectedStatus / intervalSeconds / timeoutSeconds / retries；
  // required 同契约子集（create: name+type+target；update 无 body required）。
  create_monitor: obj({
    body: obj(
      {
        name: str({ maxLength: 32 }),
        group: str({ maxLength: 20 }),
        type: { type: 'string', enum: ['http', 'tcp', 'ping'] },
        target: str({ maxLength: 2000, pattern: '^[^"\\u0000-\\u001f]*$' }),
        method: { type: 'string', enum: ['GET', 'HEAD'] },
        expectedStatus: int({ minimum: 100, maximum: 599 }),
        intervalSeconds: int({ minimum: 60, maximum: 300 }),
        timeoutSeconds: int({ minimum: 1, maximum: 60 }),
        retries: int({ minimum: 0, maximum: 5 }),
      },
      ['name', 'type', 'target'],
    ),
  }),
  update_monitor: obj({
    id: NUMERIC_ID,
    body: obj({
      name: str({ maxLength: 32 }),
      group: str({ maxLength: 20 }),
      method: { type: 'string', enum: ['GET', 'HEAD'] },
      expectedStatus: int({ minimum: 100, maximum: 599 }),
      intervalSeconds: int({ minimum: 60, maximum: 300 }),
      timeoutSeconds: int({ minimum: 1, maximum: 60 }),
      retries: int({ minimum: 0, maximum: 5 }),
    }),
  }),
  toggle_monitor: obj({ id: NUMERIC_ID, enabled: bool() }, ['id', 'enabled']),
  // P1-2：与路由契约 B4MaintenanceCreate 逐字段同命名（camelCase）：
  // title ≤80 / scopeType / scopeMonitorIds ≤50 / scopeGroup ≤20 / startsAt ≤40 / endsAt ≤40 / note ≤200；
  // required 同契约（title + scopeType + startsAt + endsAt）。域校验（validateWindowInput）同键。
  create_maintenance_window: obj({
    body: obj(
      {
        title: str({ maxLength: 80 }),
        scopeType: { type: 'string', enum: ['all', 'monitors', 'group'] },
        scopeMonitorIds: { type: 'array', maxItems: 50, items: int({ minimum: 1 }) },
        scopeGroup: str({ maxLength: 20 }),
        startsAt: str({ maxLength: 40 }),
        endsAt: str({ maxLength: 40 }),
        note: str({ maxLength: 200 }),
      },
      ['title', 'scopeType', 'startsAt', 'endsAt'],
    ),
  }),
  // P1-2（批次 6 A7 后修复轮）：与路由契约 B4StatusEventCreate 逐字段同命名（camelCase）：
  // title ≤80 / scopeType / scopeMonitorIds ≤50 / scopeGroup ≤20 / note ≤500；
  // required 同契约（title + scopeType）。域校验（validateEventInput）即按这些键读取。
  create_status_event: obj({
    body: obj(
      {
        title: str({ maxLength: 80 }),
        scopeType: { type: 'string', enum: ['all', 'monitors', 'group'] },
        scopeMonitorIds: { type: 'array', maxItems: 50, items: int({ minimum: 1 }) },
        scopeGroup: str({ maxLength: 20 }),
        note: str({ maxLength: 500 }),
      },
      ['title', 'scopeType'],
    ),
  }),
});

export const WRITE_TOOL_INPUT_SCHEMAS: Readonly<Record<WriteToolName, Schema>> = Object.freeze({
  ...ROUTING_WRITE_TOOL_INPUT_SCHEMAS,
  ...TRIGGER_WRITE_TOOL_INPUT_SCHEMAS,
  ...OUTPUT_WRITE_TOOL_INPUT_SCHEMAS,
  ...CONFIG_WRITE_TOOL_INPUT_SCHEMAS,
  ...BUDGET_WRITE_TOOL_INPUT_SCHEMAS,
  ...TVBOX_WRITE_TOOL_INPUT_SCHEMAS,
  ...ADOPT_DRAFT_TOOL_INPUT_SCHEMAS,
  ...PLAN_WRITE_TOOL_INPUT_SCHEMAS,
}) as Readonly<Record<WriteToolName, Schema>>;

/** 工具描述（进入模型上下文；不含路径与敏感词）。 */
export const WRITE_TOOL_DESCRIPTIONS: Readonly<Record<WriteToolName, string>> = Object.freeze({
  create_resource:
    '生成新建内容类资源（规则集、TVBox 配置、书源、OPML、raw）的提案；生成后需管理员确认才会执行',
  update_resource:
    '生成修改内容类资源元数据（名称、描述、启停、间隔）的提案（高危，需二次确认）；不支持修改来源地址与内容',
  delete_resource: '生成删除内容类资源的提案（不可恢复；执行前保留脱敏快照；需二次确认）',
  toggle_aggregate: '生成启用或停用聚合的提案（高危：停用后公开链接立即失效；需二次确认）',
  delete_aggregate: '生成删除聚合的提案（不可恢复；执行前保留快照；需二次确认）',
  update_aggregate_budget: '生成更新 AI 聚合预算配置的提案（高危：改变网关预算拦截；需二次确认）',
  update_subscription: '生成本地订阅备注、标签类字段更新的提案；不支持修改来源地址、内容与令牌',
  toggle_subscription: '生成启用或停用订阅的提案（高危：停用后聚合输出缺少该成员；需二次确认）',
  delete_subscription: '生成删除订阅的提案（执行前保留快照；需二次确认）',
  create_monitor: '生成新建服务监控项的提案（高危：创建即开始周期探测；需二次确认）',
  update_monitor: '生成修改监控项配置的提案；不支持修改目标与类型',
  toggle_monitor: '生成启用或停用监控项的提案（高危：停用形成监控盲区；需二次确认）',
  create_maintenance_window:
    '生成创建维护窗口的提案（高危：窗口内抑制告警，最长 30 天；需二次确认）',
  create_status_event: '生成创建状态页事件的提案（高危：创建后对外公开；需二次确认）',
  ...TRIGGER_WRITE_TOOL_DESCRIPTIONS,
  ...OUTPUT_WRITE_TOOL_DESCRIPTIONS,
  ...CONFIG_WRITE_TOOL_DESCRIPTIONS,
  ...BUDGET_WRITE_TOOL_DESCRIPTIONS,
  ...TVBOX_WRITE_TOOL_DESCRIPTIONS,
  ...ADOPT_DRAFT_TOOL_DESCRIPTIONS,
  ...PLAN_WRITE_TOOL_DESCRIPTIONS,
}) as Readonly<Record<WriteToolName, string>>;

export function isWriteToolName(value: unknown): value is WriteToolName {
  return typeof value === 'string' && (WRITE_TOOL_NAMES as readonly string[]).includes(value);
}

/** 编译期完整性：路由承载清单逐键齐全（漏键即类型错误），且合并清单含全部来源。 */
const ROUTING_KEYS_COMPLETE: Record<(typeof ROUTING_WRITE_TOOL_NAMES)[number], true> = {
  create_resource: true,
  update_resource: true,
  delete_resource: true,
  toggle_aggregate: true,
  delete_aggregate: true,
  update_aggregate_budget: true,
  update_subscription: true,
  toggle_subscription: true,
  delete_subscription: true,
  create_monitor: true,
  update_monitor: true,
  toggle_monitor: true,
  create_maintenance_window: true,
  create_status_event: true,
};
void ROUTING_KEYS_COMPLETE;
void (ROUTING_WRITE_TOOL_INPUT_SCHEMAS as Record<
  (typeof ROUTING_WRITE_TOOL_NAMES)[number],
  Schema
>);
