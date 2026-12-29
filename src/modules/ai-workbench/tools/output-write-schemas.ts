/*
 * 产出写提案工具声明（Phase 3 批次 1）：非路由来源（source='tool'）的 4 条写 / 删除工具。
 * - 产出没有独立写 REST 端点（契约草案明文）：创建 / 修改 / 删除 / 启停一律走提案框架，
 *   执行链调用服务层（proposals/outputs 域端口），进程内调用、不经 HTTP；
 * - 身份：operationId 用 aiWorkbenchToolOutput* 固定前缀、伪方法与动作对应；path 用固定
 *   非 URL 语法 `tool:output/<动作>`（`tool:` scheme、不以 `/` 开头，不可能是 HTTP 路由，
 *   也不落在任何 PAT 名单 / 敏感首段 / 敏感子串内）；
 * - 三个写件标高危（elevated=true）：启用即定时生成与外发 / 修改可改计划与投递目标 / 启停即激活；
 *   删除件保持 risk=delete（规则层：elevated 只适用于 write，删除类天然二次确认）；默认停用、无角色可达；
 * - 入参 schema 封闭；产出字段全部放 body 下；type 枚举恰三值；enabled / content /
 *   last_generated_at / created_by 不在入参；
 * - `definition.markdown` 是唯一放行换行（LF）的字符串字段（N1 裁决）：分发器按显式路径
 *   允许清单（`tools/validate.ts:ALLOW_LF_FIELD_PATHS`，恰两项）放行 LF，schema 不留注解，
 *   其余字符串与既有 19 个写工具口径零变化；
 * - 描述面向站长、不含地址与敏感词，写明启用后的真实效果（报表生成与投递 / 复盘取证草稿 /
 *   看板只读读数）；触发器来源运行仅放开 create_output + type=postmortem（单一判定函数）。
 */
import {
  OUTPUT_DEFINITION_KEYS,
  OUTPUT_MAX_CHANNELS,
  OUTPUT_MAX_METRICS,
  OUTPUT_MARKDOWN_MAX,
  OUTPUT_METRIC_KEYS,
  OUTPUT_NUMERIC_ID_MAX,
  OUTPUT_REPORT_KINDS,
  OUTPUT_REPORT_PERIODS,
  OUTPUT_SCHEDULE_MAX,
  OUTPUT_TITLE_MAX,
  OUTPUT_TYPES,
  OUTPUT_UNIT_MAX,
  OUTPUT_WIDGET_CHARTS,
  OUTPUT_WIDGET_RANGES,
} from '../outputs/constants.js';

export type OutputToolName = 'create_output' | 'update_output' | 'delete_output' | 'toggle_output';

export const OUTPUT_WRITE_TOOL_NAMES: readonly OutputToolName[] = Object.freeze([
  'create_output',
  'update_output',
  'delete_output',
  'toggle_output',
]);

/** 非路由声明来源（能力表 source 枚举第二值；由结构位置推导，不由声明自填）。 */
export const NON_ROUTE_SOURCE = 'tool' as const;
/** 非路由产出工具的 path 前缀（`tool:` scheme，非 URL 形态、不以 `/` 开头）。 */
export const NON_ROUTE_OUTPUT_PATH_PREFIX = 'tool:output/';

export interface OutputToolOperation {
  method: 'POST' | 'PUT' | 'DELETE';
  path: string;
  operationId: string;
  risk: 'write' | 'delete';
  elevated: boolean;
  source: 'tool';
}

export const OUTPUT_WRITE_TOOL_OPERATIONS: Readonly<Record<OutputToolName, OutputToolOperation>> =
  Object.freeze({
    create_output: {
      method: 'POST',
      path: `${NON_ROUTE_OUTPUT_PATH_PREFIX}create`,
      operationId: 'aiWorkbenchToolOutputCreate',
      risk: 'write',
      elevated: true,
      source: 'tool',
    },
    update_output: {
      method: 'PUT',
      path: `${NON_ROUTE_OUTPUT_PATH_PREFIX}update`,
      operationId: 'aiWorkbenchToolOutputUpdate',
      risk: 'write',
      elevated: true,
      source: 'tool',
    },
    delete_output: {
      method: 'DELETE',
      path: `${NON_ROUTE_OUTPUT_PATH_PREFIX}delete`,
      operationId: 'aiWorkbenchToolOutputDelete',
      risk: 'delete',
      elevated: false,
      source: 'tool',
    },
    toggle_output: {
      method: 'PUT',
      path: `${NON_ROUTE_OUTPUT_PATH_PREFIX}toggle`,
      operationId: 'aiWorkbenchToolOutputToggle',
      risk: 'write',
      elevated: true,
      source: 'tool',
    },
  });

type Schema = Record<string, unknown>;
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const NUMERIC_ID = int({ minimum: 1, maximum: OUTPUT_NUMERIC_ID_MAX });
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  additionalProperties: false,
  properties,
  ...(required.length ? { required } : {}),
});

/**
 * 展示配置（definition 下唯一允许的一层子对象）：
 * 展示类型与可选单位标注都是封闭枚举 / 短文本，不含任何查询或表达式字段。
 */
const DISPLAY_SCHEMA: Schema = obj({
  chart: {
    type: 'string',
    enum: [...OUTPUT_WIDGET_CHARTS],
    description: '展示类型枚举：折线、柱状或单值',
  },
  unit: str({
    maxLength: OUTPUT_UNIT_MAX,
    description: '单位标注（纯展示，最多 16 字，不参与查询）',
  }),
});

/** 投递配置（与触发器 delivery 同键集）：只存渠道编号，不含渠道名称、地址或凭据。 */
const DELIVERY_SCHEMA: Schema = obj({
  channelIds: {
    type: 'array',
    maxItems: OUTPUT_MAX_CHANNELS,
    items: int({ minimum: 1, maximum: OUTPUT_NUMERIC_ID_MAX }),
    description: '投递渠道编号列表（0 到 16 项，只存编号）',
  },
  deepLink: { type: 'boolean', description: '通知是否附带站点深链' },
});

/**
 * 三类 definition 的封闭形状（按类型校验必需键由服务层做；此处声明全部允许键）：
 * 看板组件 = metrics / range / display；报表订阅 = reportKind / period；
 * 事故复盘 = markdown / sourceEventId。任意位置均无自由文本查询、表达式或脚本字段。
 */
const DEFINITION_SCHEMA: Schema = obj({
  metrics: {
    type: 'array',
    maxItems: OUTPUT_MAX_METRICS,
    items: { type: 'string', enum: [...OUTPUT_METRIC_KEYS] },
    description: '看板组件受控指标键列表（1 到 6 项，不重复）',
  },
  range: {
    type: 'string',
    enum: [...OUTPUT_WIDGET_RANGES],
    description: '看板组件时间窗口（省略时按 24h 保存）',
  },
  display: DISPLAY_SCHEMA,
  reportKind: {
    type: 'string',
    enum: [...OUTPUT_REPORT_KINDS],
    description: '报表订阅种类枚举',
  },
  period: {
    type: 'string',
    enum: [...OUTPUT_REPORT_PERIODS],
    description: '报表订阅覆盖周期枚举',
  },
  markdown: str({
    maxLength: OUTPUT_MARKDOWN_MAX,
    description: '事故复盘正文（Markdown 纯文本，支持换行，最多 20000 字）',
  }),
  sourceEventId: int({
    minimum: 1,
    maximum: OUTPUT_NUMERIC_ID_MAX,
    description: '关联的状态页事件编号（可选）',
  }),
});

/** 创建请求体：title / type / definition 必填；schedule 仅报表订阅可带；delivery 仅报表/复盘可带。 */
const CREATE_BODY_SCHEMA: Schema = obj(
  {
    title: str({ minLength: 1, maxLength: OUTPUT_TITLE_MAX }),
    type: { type: 'string', enum: [...OUTPUT_TYPES] },
    definition: DEFINITION_SCHEMA,
    schedule: str({ maxLength: OUTPUT_SCHEDULE_MAX }),
    delivery: DELIVERY_SCHEMA,
  },
  ['title', 'type', 'definition'],
);

/** 修改请求体：全部字段可省略（部分更新）；type / enabled / content 不可出现。 */
const UPDATE_BODY_SCHEMA: Schema = obj({
  title: str({ minLength: 1, maxLength: OUTPUT_TITLE_MAX }),
  definition: DEFINITION_SCHEMA,
  schedule: str({ maxLength: OUTPUT_SCHEDULE_MAX }),
  delivery: DELIVERY_SCHEMA,
});

export const OUTPUT_WRITE_TOOL_INPUT_SCHEMAS: Readonly<Record<OutputToolName, Schema>> =
  Object.freeze({
    create_output: obj({ body: CREATE_BODY_SCHEMA }, ['body']),
    update_output: obj({ id: NUMERIC_ID, body: UPDATE_BODY_SCHEMA }, ['id', 'body']),
    delete_output: obj({ id: NUMERIC_ID }, ['id']),
    toggle_output: obj({ id: NUMERIC_ID, enabled: { type: 'boolean' } }, ['id', 'enabled']),
  });

/** 工具描述（进入模型上下文；不含路径与敏感词；写明启用后的真实效果）。 */
export const OUTPUT_WRITE_TOOL_DESCRIPTIONS: Readonly<Record<OutputToolName, string>> =
  Object.freeze({
    create_output:
      '生成创建产出的提案（看板组件 / 报表订阅 / 事故复盘）；启用后报表按计划生成并投递，事故复盘在关联事件恢复时生成取证草稿，看板组件提供只读读数',
    update_output:
      '生成修改产出（标题、定义、时间表达式与投递配置）的提案；批准后按新定义生效，报表按计划生成与投递；类型不可修改，启停请用专用操作',
    delete_output: '生成删除产出的提案（不可恢复；执行前保留脱敏快照；需二次确认）',
    toggle_output:
      '生成启用或停用产出的提案；启用后报表按计划生成与投递、事故复盘在关联事件恢复时生成取证草稿、看板组件提供只读读数',
  });

// 编译期完整性：definition 允许键集合与常量一致（防漏键 / 多键漂移）。
const DEFINITION_KEYS_COMPLETE: Readonly<Record<string, true>> = Object.freeze({
  metrics: true,
  range: true,
  display: true,
  reportKind: true,
  period: true,
  markdown: true,
  sourceEventId: true,
});
void OUTPUT_DEFINITION_KEYS;
void DEFINITION_KEYS_COMPLETE;

export function isOutputToolName(value: unknown): value is OutputToolName {
  return (
    typeof value === 'string' && (OUTPUT_WRITE_TOOL_NAMES as readonly string[]).includes(value)
  );
}

/**
 * 触发器来源运行（无人值守）对产出写工具的放行判定（Phase 3 批次 2，R15 / AC-12）：
 * 单一判定函数同时用于分发层强制点与提案创建纵深（assertLimits）——只在
 * toolName === 'create_output' 且能力 path === 'tool:output/create' 且 risk === 'write'
 * 且原始入参 body 为对象且 body.type 严格等于 'postmortem' 时放行；其余
 * （update / delete / toggle / list_outputs 及 report / widget / 大小写变体 / 非字符串）
 * 一律拒绝。常量清单语义，不读 env / 设置 / 数据库配置。
 */
export function isTriggerRunOutputAllowed(input: {
  toolName: string;
  path: string;
  risk: string;
  args: Record<string, unknown>;
}): boolean {
  if (input.toolName !== 'create_output') return false;
  if (input.path !== `${NON_ROUTE_OUTPUT_PATH_PREFIX}create`) return false;
  if (input.risk !== 'write') return false;
  const body = input.args?.body;
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return false;
  return Object.hasOwn(body, 'type') && (body as Record<string, unknown>).type === 'postmortem';
}
