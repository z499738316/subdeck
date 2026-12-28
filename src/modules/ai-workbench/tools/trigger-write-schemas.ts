/*
 * 触发器写提案工具声明（Phase 2 批次 1）：非路由来源（source='tool'）的 4 条写 / 删除工具。
 * - 触发器没有独立写 REST 端点（契约草案明文）：创建 / 修改 / 删除 / 启停一律走提案框架，
 *   执行链调用服务层（proposals/triggers 域端口），进程内调用、不经 HTTP；
 * - 身份（operationId 用 aiWorkbenchToolTrigger* 固定前缀、伪方法与动作对应）只用于能力
 *   登记、机器锁定与提案行取值；path 用固定非 URL 语法 `tool:trigger/<动作>`（`tool:`
 *   scheme、不以 `/` 开头，不可能是 HTTP 路由，也不落在任何 PAT 名单 / 敏感首段 /
 *   敏感子串内，T1-06；一眼可识别为非路由条目——MIN-6 身份卫生）；
 * - 入参 schema 封闭；触发器字段全部放 body 下（提案 payload 顶层键仍落在既有白名单）；
 *   type 枚举只含 cron / event（Webhook 本批不开放，T3-05 双层校验的 schema 层）；
 *   enabled / webhook_token 不在入参（AC-07）；
 * - 描述面向站长、不含地址与敏感词，写明 Webhook 暂未开放与「启用不执行调度」。
 */

export type TriggerToolName =
  | 'create_trigger'
  | 'update_trigger'
  | 'delete_trigger'
  | 'toggle_trigger'
  | 'create_digest_trigger';

export const TRIGGER_WRITE_TOOL_NAMES: readonly TriggerToolName[] = Object.freeze([
  'create_trigger',
  'update_trigger',
  'delete_trigger',
  'toggle_trigger',
  'create_digest_trigger',
]);

/** 非路由声明来源（能力表 source 枚举第二值；T1-03：由结构位置推导，不由声明自填）。 */
export const NON_ROUTE_SOURCE = 'tool' as const;
/**
 * 非路由声明的 path 前缀（MIN-6 身份卫生）：`tool:` scheme + 动作段，非 URL 形态、
 * 不以 `/` 开头，与任何真实路由 / PAT 名单 / 敏感子串不相交；一眼可识别为非路由条目。
 */
export const NON_ROUTE_TRIGGER_PATH_PREFIX = 'tool:trigger/';

export interface TriggerToolOperation {
  method: 'POST' | 'PUT' | 'DELETE';
  path: string;
  operationId: string;
  risk: 'write' | 'delete';
  elevated: boolean;
  source: 'tool';
}

export const TRIGGER_WRITE_TOOL_OPERATIONS: Readonly<
  Record<TriggerToolName, TriggerToolOperation>
> = Object.freeze({
  create_trigger: {
    method: 'POST',
    path: `${NON_ROUTE_TRIGGER_PATH_PREFIX}create`,
    operationId: 'aiWorkbenchToolTriggerCreate',
    risk: 'write',
    // M-6 终审返工（00 裁决「四工具标高危」）：激活无人值守运行须显式确认 → 高危。
    elevated: true,
    source: 'tool',
  },
  update_trigger: {
    method: 'PUT',
    path: `${NON_ROUTE_TRIGGER_PATH_PREFIX}update`,
    operationId: 'aiWorkbenchToolTriggerUpdate',
    risk: 'write',
    // M-6：改模板 / 角色 / 投递影响无人值守行为 → 高危。
    elevated: true,
    source: 'tool',
  },
  delete_trigger: {
    method: 'DELETE',
    path: `${NON_ROUTE_TRIGGER_PATH_PREFIX}delete`,
    operationId: 'aiWorkbenchToolTriggerDelete',
    risk: 'delete',
    // delete 风险不受 elevated 修饰（DDL CHECK：elevated=1 仅限 write），分发层已按来源拒。
    elevated: false,
    source: 'tool',
  },
  toggle_trigger: {
    method: 'PUT',
    path: `${NON_ROUTE_TRIGGER_PATH_PREFIX}toggle`,
    operationId: 'aiWorkbenchToolTriggerToggle',
    risk: 'write',
    // M-6：启用即激活无人值守运行与外发 → 高危（显式确认）。
    elevated: true,
    source: 'tool',
  },
  create_digest_trigger: {
    method: 'POST',
    path: `${NON_ROUTE_TRIGGER_PATH_PREFIX}create-digest`,
    operationId: 'aiWorkbenchToolTriggerCreateDigest',
    risk: 'write',
    // 与四件同一高危口径：值班总结启用后按计划自动运行并外发通知。
    elevated: true,
    source: 'tool',
  },
});

type Schema = Record<string, unknown>;
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const NUMERIC_ID = int({ minimum: 1, maximum: 999_999_999_999 });
/** 三个 JSON 字段：递归封闭对象（显式属性 + additionalProperties:false，T3-04-1）；
 * 值只能是标量或标量数组（深度不超过契约可表达层）。 */
const JSON_FIELD = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});
// 分发器对 body 值只支持单一 type（boolean/integer/string/object/array），标量字段
// 一律用单一类型声明（联合类型标量会被 validateBodyObject 拒绝）。
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

/** 触发器字段集合（body 键下；01 §4.2）：name/type/schedule/eventKey/promptTemplate 必填，
 * filter/delivery/dedupe/agent 可省略。 */
export const TRIGGER_BODY_SCHEMA = Object.freeze(
  obj(
    {
      name: str({ minLength: 1, maxLength: 64 }),
      // Webhook 本批不开放（AC-07 / T3-05）：枚举只有 cron 与 event，服务层独立再校验。
      type: { type: 'string', enum: ['cron', 'event'] },
      schedule: str({ maxLength: 512 }),
      eventKey: str({ minLength: 1, maxLength: 64, pattern: '^[a-z0-9_.]{1,64}$' }),
      promptTemplate: str({ minLength: 1, maxLength: 8000 }),
      filter: JSON_FIELD({
        field: str({ maxLength: 64 }),
        op: { type: 'string', enum: ['eq', 'ne', 'exists', 'gt', 'lt'] },
        // 过滤值本批只收字符串形式（形状校验，N3）；批 2 事件目录冻结后按需扩展。
        value: str({ maxLength: 200 }),
      }),
      delivery: JSON_FIELD({
        channelIds: {
          type: 'array',
          maxItems: 16,
          items: int({ minimum: 1, maximum: 999_999_999_999 }),
        },
        deepLink: { type: 'boolean' },
      }),
      dedupe: JSON_FIELD({
        cooldownSeconds: int({ minimum: 0, maximum: 31_536_000 }),
        suppressDuplicate: { type: 'boolean' },
      }),
      agent: str({ minLength: 1, maxLength: 64 }),
    },
    ['name', 'type', 'promptTemplate'],
  ),
);

export const TRIGGER_WRITE_TOOL_INPUT_SCHEMAS: Readonly<Record<TriggerToolName, Schema>> =
  Object.freeze({
    create_trigger: obj({ body: TRIGGER_BODY_SCHEMA }, ['body']),
    update_trigger: obj({ id: NUMERIC_ID, body: { ...TRIGGER_BODY_SCHEMA, required: [] } }, [
      'id',
      'body',
    ]),
    delete_trigger: obj({ id: NUMERIC_ID }, ['id']),
    toggle_trigger: obj({ id: NUMERIC_ID, enabled: { type: 'boolean' } }, ['id', 'enabled']),
    // 值班总结（批次 3，N3）：入参只有周期与可改字段（放 body 载体，与 create_trigger
    // 同形——提案 payload 顶层键仍落在既有白名单）；名称 / 模板 / 类型 / 预设标记全为
    // 服务端常量（T-D-01：入参无标记键，防伪造预设）。时间缺省用预设默认（每日 09:00 /
    // 每周一 09:00），投递 / 去重与普通触发器同形。
    create_digest_trigger: obj(
      {
        body: obj(
          {
            period: { type: 'string', enum: ['daily', 'weekly'] },
            schedule: str({ maxLength: 512 }),
            delivery: JSON_FIELD({
              channelIds: {
                type: 'array',
                maxItems: 16,
                items: int({ minimum: 1, maximum: 999_999_999_999 }),
              },
              deepLink: { type: 'boolean' },
            }),
            dedupe: JSON_FIELD({
              cooldownSeconds: int({ minimum: 0, maximum: 31_536_000 }),
              suppressDuplicate: { type: 'boolean' },
            }),
          },
          ['period'],
        ),
      },
      ['body'],
    ),
  });

/** 工具描述（进入模型上下文；不含路径与敏感词；Webhook 暂未开放写明，T3-05-1）。 */
export const TRIGGER_WRITE_TOOL_DESCRIPTIONS: Readonly<Record<TriggerToolName, string>> =
  Object.freeze({
    create_trigger:
      '生成创建触发器的提案（高危：启用后按计划与站内事件自动运行并发通知，需二次确认）；支持定时（cron）与事件（event）类型，Webhook 类型暂未开放',
    update_trigger:
      '生成修改触发器配置（名称、时间表达式、事件键、过滤条件、指定角色、提示词模板、投递与去重配置）的提案（高危：影响无人值守运行与通知，需二次确认）；类型不可修改，启停请用专用操作',
    delete_trigger: '生成删除触发器的提案（不可恢复；执行前保留脱敏快照；需二次确认）',
    toggle_trigger: '生成启用或停用触发器的提案（高危：启用后开始自动运行，需二次确认）',
    create_digest_trigger:
      '生成创建值班总结触发器的提案（每日或每周一条，内置总结模板不可修改，同周期至多一个；运行只读聚合不调用工具，按时把触发器运行情况汇总成通知）。参数：period（daily 或 weekly）、可选 schedule（标准 cron，默认每天或每周一 09:00）、可选投递与去重配置',
  });

export function isTriggerToolName(value: unknown): value is TriggerToolName {
  return (
    typeof value === 'string' && (TRIGGER_WRITE_TOOL_NAMES as readonly string[]).includes(value)
  );
}
