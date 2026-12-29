/*
 * AI 工作台产出只读契约（Phase 3 批次 1，端点 19/20）。
 * 本前缀所有操作只对管理员登录会话开放（PAT 一律 403，policy.ts COOKIE_ONLY 逐条登记），
 * 全部 config.ai: false（工作台不需要调用自身，敏感首段 ai-workbench；产出专用理由）。
 * 产出没有独立写 REST 端点（契约草案明文）：路径含 outputs 的操作恰为本文件三个 GET
 * （列表 / 详情 / 读数），创建 / 修改 / 删除 / 启停一律走提案框架（AC-03-5 / AC-04-5 负面断言锁定）。
 * 响应为显式字段白名单（封闭对象）：列表不含 definition / delivery / content 及渠道名称；
 * 详情带全（definition 按类型结构化、delivery 结构化、channelNames 服务端派生、content 可空、sourceEventLabel 事件派生）；
 * 列表返回全部行、编号倒序、不分页（与触发器列表同口径）。
 * 纯常量，不 import Fastify/db/service/环境。
 */
import { AI_WORKBENCH_REASONS } from './ai-workbench-proposals-contracts.js';
import {
  OUTPUT_MARKDOWN_MAX,
  OUTPUT_MAX_CHANNELS,
  OUTPUT_MAX_METRICS,
  OUTPUT_METRIC_KEYS,
  OUTPUT_NUMERIC_ID_MAX,
  OUTPUT_REPORT_KINDS,
  OUTPUT_REPORT_PERIODS,
  OUTPUT_TITLE_MAX,
  OUTPUT_TYPES,
  OUTPUT_UNIT_MAX,
  OUTPUT_WIDGET_CHARTS,
  OUTPUT_WIDGET_RANGES,
} from '../../../modules/ai-workbench/outputs/constants.js';

type Schema = Record<string, unknown>;
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});
const NULLABLE_STR: Schema = { type: ['string', 'null'] };
const NULLABLE_INT: Schema = { type: ['integer', 'null'] };

/** 展示配置（definition 下唯一一层子对象；封闭枚举 + 短单位标注）。 */
const OUTPUT_DISPLAY: Schema = obj(
  {
    chart: { type: 'string', enum: [...OUTPUT_WIDGET_CHARTS] },
    unit: str({ maxLength: OUTPUT_UNIT_MAX }),
  },
  ['chart'],
);

/** 投递配置（与触发器 delivery 同键集；只存渠道编号，不含渠道名称、地址或凭据）。 */
const OUTPUT_DELIVERY: Schema = obj({
  channelIds: {
    type: 'array',
    maxItems: OUTPUT_MAX_CHANNELS,
    items: int({ minimum: 1, maximum: OUTPUT_NUMERIC_ID_MAX }),
  },
  deepLink: { type: 'boolean' },
});

/** 三类 definition 的封闭形状（按类型返回对应键；键白名单不含任何查询 / 表达式 / 脚本字段）。 */
const OUTPUT_DEFINITION: Schema = obj({
  metrics: {
    type: 'array',
    maxItems: OUTPUT_MAX_METRICS,
    items: { type: 'string', enum: [...OUTPUT_METRIC_KEYS] },
  },
  range: { type: 'string', enum: [...OUTPUT_WIDGET_RANGES] },
  display: OUTPUT_DISPLAY,
  reportKind: { type: 'string', enum: [...OUTPUT_REPORT_KINDS] },
  period: { type: 'string', enum: [...OUTPUT_REPORT_PERIODS] },
  markdown: str({ maxLength: OUTPUT_MARKDOWN_MAX }),
  sourceEventId: int({ minimum: 1, maximum: OUTPUT_NUMERIC_ID_MAX }),
});

const OUTPUT_LIST_ITEM = {
  id: int({ minimum: 1 }),
  title: str({ minLength: 1, maxLength: OUTPUT_TITLE_MAX }),
  type: { type: 'string', enum: [...OUTPUT_TYPES] },
  schedule: NULLABLE_STR,
  enabled: { type: 'boolean' },
  /** 最近生成时间（可空：尚未生成时为 null）。 */
  lastGeneratedAt: NULLABLE_INT,
  createdAt: int(),
  updatedAt: int(),
  /** 可读计划说明（报表订阅复用 cron 描述；其他类型 null）。 */
  scheduleDescription: NULLABLE_STR,
};

/** 产出列表条目（不含 definition / delivery / content / 渠道名称）。 */
export const AI_WORKBENCH_OUTPUT_LIST_ITEM = obj(OUTPUT_LIST_ITEM, Object.keys(OUTPUT_LIST_ITEM));

/** 产出详情 = 列表条目 + 定义 + 投递配置 + 渠道名称 + 最近生成物。 */
export const AI_WORKBENCH_OUTPUT_DETAIL = obj(
  {
    ...OUTPUT_LIST_ITEM,
    definition: OUTPUT_DEFINITION,
    delivery: OUTPUT_DELIVERY,
    /** 投递渠道名称列表（服务端派生封闭字段：剥控制字符、限长 40；渠道被删显示「编号 N 渠道」）。 */
    channelNames: { type: 'array', maxItems: OUTPUT_MAX_CHANNELS, items: str({ maxLength: 40 }) },
    /** 最近一次生成物正文（报表全文 / 复盘取证草稿；未生成为 null）。 */
    content: NULLABLE_STR,
    /** 关联事件派生显示（未配置或非复盘为 null；悬空为「关联事件不存在」，存在为「关联事件存在」）。 */
    sourceEventLabel: NULLABLE_STR,
  },
  [
    'definition',
    'delivery',
    'channelNames',
    'content',
    'sourceEventLabel',
    ...Object.keys(OUTPUT_LIST_ITEM),
  ],
);

export const AI_WORKBENCH_OUTPUT_LIST_RESPONSE = obj(
  { data: { type: 'array', items: ref('AiWorkbenchOutputListItem') } },
  ['data'],
);
export const AI_WORKBENCH_OUTPUT_DETAIL_RESPONSE = obj({ data: ref('AiWorkbenchOutputDetail') }, [
  'data',
]);

/** 读数分桶点：at 为桶起点毫秒时间戳，value 为数值或 null（缺数据 / 保留期外）。 */
const OUTPUT_READINGS_POINT = obj({ at: int(), value: { type: ['number', 'null'] } }, [
  'at',
  'value',
]);

const OUTPUT_READINGS_SUMMARY = obj(
  { total: { type: 'number' }, peak: { type: 'number' }, trough: { type: 'number' } },
  ['total', 'peak', 'trough'],
);

const OUTPUT_READINGS_METRIC = obj(
  {
    key: { type: 'string', enum: [...OUTPUT_METRIC_KEYS] },
    points: { type: 'array', maxItems: 60, items: OUTPUT_READINGS_POINT },
    summary: { anyOf: [{ type: 'null' }, OUTPUT_READINGS_SUMMARY] },
    missing: { type: 'boolean' },
  },
  ['key', 'points', 'summary', 'missing'],
);

export const AI_WORKBENCH_OUTPUT_READINGS = obj(
  {
    outputId: int({ minimum: 1 }),
    range: { type: 'string', enum: [...OUTPUT_WIDGET_RANGES] },
    granularityMs: int({ minimum: 1 }),
    generatedAt: int(),
    windowStart: int(),
    windowEnd: int(),
    /** 保留期最早可查时刻（数据覆盖起点）。 */
    coverageStart: int(),
    empty: { type: 'boolean' },
    coverageNote: NULLABLE_STR,
    metrics: { type: 'array', maxItems: OUTPUT_MAX_METRICS, items: OUTPUT_READINGS_METRIC },
  },
  [
    'outputId',
    'range',
    'granularityMs',
    'generatedAt',
    'windowStart',
    'windowEnd',
    'coverageStart',
    'empty',
    'coverageNote',
    'metrics',
  ],
);

export const AI_WORKBENCH_OUTPUT_READINGS_RESPONSE = obj(
  { data: ref('AiWorkbenchOutputReadings') },
  ['data'],
);

export const AI_WORKBENCH_OUTPUT_ROUTES = Object.freeze([
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/outputs',
    operationId: 'aiWorkbenchOutputList',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.output,
    summary: '产出列表（全部行，编号倒序；不含定义正文与投递配置）',
    query: 'EmptyQuery',
    success: { status: 200, schema: 'AiWorkbenchOutputListResponse' },
    errors: [401, 403, 405, 422, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/outputs/:id',
    operationId: 'aiWorkbenchOutputGet',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.output,
    summary: '产出详情（含定义、投递配置与最近生成物；写操作一律经提案）',
    query: 'EmptyQuery',
    params: 'AiWorkbenchIdParams',
    success: { status: 200, schema: 'AiWorkbenchOutputDetailResponse' },
    errors: [401, 403, 404, 405, 422, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/ai-workbench/outputs/:id/readings',
    operationId: 'aiWorkbenchOutputReadings',
    ai: false,
    aiReason: AI_WORKBENCH_REASONS.outputReadings,
    summary: '看板组件只读读数（受控指标键与时间窗，不接受查询参数）',
    query: 'EmptyQuery',
    params: 'AiWorkbenchIdParams',
    success: { status: 200, schema: 'AiWorkbenchOutputReadingsResponse' },
    errors: [401, 403, 404, 405, 422, 500],
  },
]);

export const AI_WORKBENCH_OUTPUT_SCHEMAS = {
  AiWorkbenchOutputListItem: AI_WORKBENCH_OUTPUT_LIST_ITEM,
  AiWorkbenchOutputDetail: AI_WORKBENCH_OUTPUT_DETAIL,
  AiWorkbenchOutputListResponse: AI_WORKBENCH_OUTPUT_LIST_RESPONSE,
  AiWorkbenchOutputDetailResponse: AI_WORKBENCH_OUTPUT_DETAIL_RESPONSE,
  AiWorkbenchOutputReadings: AI_WORKBENCH_OUTPUT_READINGS,
  AiWorkbenchOutputReadingsResponse: AI_WORKBENCH_OUTPUT_READINGS_RESPONSE,
};
