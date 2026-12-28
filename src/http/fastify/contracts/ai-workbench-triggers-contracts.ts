/*
 * AI 工作台触发器只读契约（Phase 2 批次 1，端点 17/18）。
 * 本前缀所有操作只对管理员登录会话开放（PAT 一律 403，policy.ts COOKIE_ONLY 逐条登记），
 * 全部 config.ai: false（工作台不需要调用自身，敏感首段 ai-workbench）。
 * 触发器没有独立写 REST 端点（契约草案明文）：路径含 triggers 的操作恰为本文件两个 GET，
 * 创建 / 修改 / 删除 / 启停一律走提案框架（AC-03-5 / AC-04-5 负面断言锁定）。
 * 响应为显式字段白名单（封闭对象）：不回传 webhook_token 及其派生值（AC-02-4）；
 * 列表不带正文（promptTemplate / filter / delivery / dedupe），详情带全（取舍 3）；
 * 列表返回全部行、编号倒序、不分页（01 §4.4，契约写明）。
 * 纯常量，不 import Fastify/db/service/环境。
 */
import { AI_WORKBENCH_REASONS } from './ai-workbench-proposals-contracts.js';

type Schema = Record<string, unknown>;
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const NULLABLE_STR: Schema = { type: ['string', 'null'] };
const NULLABLE_INT: Schema = { type: ['integer', 'null'] };
const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});
// 三个 JSON 配置字段：与工具入参声明同键集（tools/trigger-write-schemas.ts JSON_FIELD），
// 封闭对象（fastify-b3a-contract 的全契约 additionalProperties:false 断言无豁免）。
const TRIGGER_FILTER: Schema = obj({
  field: str({ maxLength: 64 }),
  op: { type: 'string', enum: ['eq', 'ne', 'exists', 'gt', 'lt'] },
  value: str({ maxLength: 200 }),
});
const TRIGGER_DELIVERY: Schema = obj({
  channelIds: { type: 'array', maxItems: 16, items: int({ minimum: 1, maximum: 999_999_999_999 }) },
  deepLink: { type: 'boolean' },
});
const TRIGGER_DEDUPE: Schema = obj({
  cooldownSeconds: int({ minimum: 0, maximum: 31_536_000 }),
  suppressDuplicate: { type: 'boolean' },
});

const TRIGGER_LIST_ITEM = {
  id: int({ minimum: 1 }),
  name: str({ minLength: 1, maxLength: 64 }),
  type: { type: 'string', enum: ['cron', 'event'] },
  schedule: NULLABLE_STR,
  eventKey: NULLABLE_STR,
  enabled: { type: 'boolean' },
  /** 指定角色名（null = 自动；角色被删后为空）。 */
  agentName: NULLABLE_STR,
  /** 到点占位时间（批次 2 仲裁写入；闸门拒绝经回滚还原为占位前值）。 */
  lastFiredAt: NULLABLE_INT,
  createdAt: int(),
  updatedAt: int(),
  /** 可读触发说明（服务端派生；缺失 null → 前端回退原表达式 / 事件键）。 */
  scheduleDescription: NULLABLE_STR,
  /** 下次触发时间点（定时且可解析；总开关关闭时界面不消费）。 */
  nextFireAt: NULLABLE_INT,
  /** 值班总结预设键（daily / weekly；普通触发器 null）。 */
  presetKey: NULLABLE_STR,
};

/** 触发器列表条目（不带正文）。 */
export const AI_WORKBENCH_TRIGGER_LIST_ITEM = obj(
  TRIGGER_LIST_ITEM,
  Object.keys(TRIGGER_LIST_ITEM),
);

/** 触发器详情 = 列表条目 + 提示词模板与三个 JSON 配置正文 + 渠道名（提案视图完整返回，AC-02-3）。 */
const TRIGGER_CHANNEL_NAMES: Schema = {
  type: 'array',
  maxItems: 16,
  items: str({ maxLength: 40 }),
};
export const AI_WORKBENCH_TRIGGER_DETAIL = obj(
  {
    ...TRIGGER_LIST_ITEM,
    promptTemplate: str({ minLength: 1, maxLength: 8000 }),
    filter: TRIGGER_FILTER,
    delivery: TRIGGER_DELIVERY,
    dedupe: TRIGGER_DEDUPE,
    /** 投递渠道名称列表（服务端派生封闭字段，T-F-02(c)）；前端不为映射拉渠道列表接口。 */
    channelNames: TRIGGER_CHANNEL_NAMES,
  },
  [
    ...Object.keys(TRIGGER_LIST_ITEM),
    'promptTemplate',
    'filter',
    'delivery',
    'dedupe',
    'channelNames',
  ],
);

export const AI_WORKBENCH_TRIGGER_LIST_RESPONSE = obj(
  {
    data: { type: 'array', items: ref('AiWorkbenchTriggerListItem') },
  },
  ['data'],
);
export const AI_WORKBENCH_TRIGGER_DETAIL_RESPONSE = obj({ data: ref('AiWorkbenchTriggerDetail') }, [
  'data',
]);

export const AI_WORKBENCH_TRIGGER_ROUTES = Object.freeze([
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/triggers',
    operationId: 'aiWorkbenchTriggerList',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.trigger,
    summary: '触发器列表（全部行，编号倒序；不含模板与配置正文）',
    query: 'EmptyQuery',
    success: { status: 200, schema: 'AiWorkbenchTriggerListResponse' },
    errors: [401, 403, 405, 422, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/triggers/:id',
    operationId: 'aiWorkbenchTriggerGet',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.trigger,
    summary: '触发器详情（含提示词模板与投递 / 去重 / 过滤配置；修改一律经提案）',
    query: 'EmptyQuery',
    params: 'AiWorkbenchIdParams',
    success: { status: 200, schema: 'AiWorkbenchTriggerDetailResponse' },
    errors: [401, 403, 404, 405, 422, 500],
  },
]);

export const AI_WORKBENCH_TRIGGER_SCHEMAS = {
  AiWorkbenchTriggerListItem: AI_WORKBENCH_TRIGGER_LIST_ITEM,
  AiWorkbenchTriggerDetail: AI_WORKBENCH_TRIGGER_DETAIL,
  AiWorkbenchTriggerListResponse: AI_WORKBENCH_TRIGGER_LIST_RESPONSE,
  AiWorkbenchTriggerDetailResponse: AI_WORKBENCH_TRIGGER_DETAIL_RESPONSE,
};
