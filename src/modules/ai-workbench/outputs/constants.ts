/*
 * AI 工作台产出数据模型常量（Phase 3 批次 1，单一事实来源）：
 * - 产出类型枚举 = 数据模型草案 §1（widget / report / postmortem），工具入参 schema、
 *   数据库 CHECK 与只读接口契约三处同集合；
 * - 三类 definition 的封闭键集合与枚举（01 §4.3）：看板组件受控指标键 / 时间窗口 / 展示类型、
 *   报表订阅种类 / 周期、事故复盘正文与关联事件编号；「只读查询、不开放任意 SQL」在 schema
 *   层即封闭——没有任何自由文本的查询 / 表达式 / 脚本字段；
 * - 各字段上限：工具入参 schema、服务层校验与只读契约共用，避免多处漂移。
 * 纯常量，不 import db/http/环境。
 */
export const OUTPUT_TYPES = ['widget', 'report', 'postmortem'] as const;
export type OutputType = (typeof OUTPUT_TYPES)[number];

export const OUTPUT_TITLE_MAX = 64;
export const OUTPUT_SCHEDULE_MAX = 512;
export const OUTPUT_MARKDOWN_MAX = 20000;
export const OUTPUT_UNIT_MAX = 16;
export const OUTPUT_MAX_METRICS = 6;
export const OUTPUT_MAX_CHANNELS = 16;
export const OUTPUT_NUMERIC_ID_MAX = 999_999_999_999;

/** definition 规范化序列化后 UTF-8 字节上限（64 KiB）。 */
export const OUTPUT_DEFINITION_MAX_BYTES = 64 * 1024;
/** delivery 规范化序列化后 UTF-8 字节上限（与触发器 JSON 字段同一上限：4096 字节）。 */
export const OUTPUT_DELIVERY_MAX_BYTES = 4096;
/** content 列写入上限（128 KiB UTF-8 字节；执行引擎生成时超限拒绝、不截断）。 */
export const OUTPUT_CONTENT_MAX_BYTES = 128 * 1024;

/**
 * 看板组件受控指标键（首版 6 键，逐键核实可从现有数据面取得，见 03-dev.md）：
 * - traffic.requests：访问请求数（access_logs COUNT，traffic-stats service.ts）；
 * - traffic.bytes：流量字节数（access_logs SUM(bytes)，traffic-stats service.ts）；
 * - traffic.errors：访问错误数（access_logs status >= 400，traffic-stats service.ts）；
 * - ai.requests：AI 网关请求数（ai_request_samples / usage，traffic-stats ai-queries.ts）；
 * - ai.errors：AI 网关错误数（ai_request_samples status >= 400，traffic-stats ai-queries.ts）；
 * - ai.cost：AI 费用估算（traffic-stats cost 聚合 / get_ai_usage）。
 * 扩展指标键须走声明变更（工具入参 schema 哈希变化 → stale → 管理员重新确认），不静默放宽。
 */
export const OUTPUT_METRIC_KEYS = [
  'traffic.requests',
  'traffic.bytes',
  'traffic.errors',
  'ai.requests',
  'ai.errors',
  'ai.cost',
] as const;
export type OutputMetricKey = (typeof OUTPUT_METRIC_KEYS)[number];
export const OUTPUT_WIDGET_RANGES = ['1h', '24h', '7d', '30d'] as const;
export const OUTPUT_WIDGET_RANGE_DEFAULT = '24h';
export const OUTPUT_WIDGET_CHARTS = ['line', 'bar', 'stat'] as const;
export const OUTPUT_REPORT_KINDS = [
  'traffic',
  'subscription_status',
  'ai_cost',
  'health',
  'host',
] as const;
export const OUTPUT_REPORT_PERIODS = ['day', 'week', 'month'] as const;

/** 各类型的 definition 封闭键集合（非本类型键一律拒绝，不静默忽略）。 */
export const OUTPUT_DEFINITION_KEYS: Readonly<Record<OutputType, readonly string[]>> =
  Object.freeze({
    widget: Object.freeze(['metrics', 'range', 'display']),
    report: Object.freeze(['reportKind', 'period']),
    postmortem: Object.freeze(['markdown', 'sourceEventId']),
  });
/** 展示配置封闭键集合（definition 下唯一允许的一层子对象）。 */
export const OUTPUT_DISPLAY_KEYS: readonly string[] = Object.freeze(['chart', 'unit']);
/** 投递配置封闭键集合（与触发器 delivery 同键集）。 */
export const OUTPUT_DELIVERY_KEYS: readonly string[] = Object.freeze(['channelIds', 'deepLink']);
