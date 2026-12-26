// 设置域常量（S6-6b-1 自 src/settings.js 搬入）。
export const DEFAULT_AI_BASE_URL = 'https://api.openai.com/v1';

/*
 * AI 网关 thinking 的全局紧急覆盖，保存在 settings 表（key: ai_thinking_override），
 * 运行时可翻、立即生效，不需要改 docker-compose 或重建容器：
 * - none（默认）：不覆盖，按每个模型资源的 thinkingPolicy / env 阈值决定；
 * - always：所有 Anthropic 上游请求（未显式提供 thinking 时）都注入 {type:"disabled"}；
 * - never：一律不注入。
 * 优先级高于 per-resource 策略与 env，是生产环境的保底开关。
 */
export const AI_THINKING_OVERRIDES = ['none', 'always', 'never'];

/*
 * AI 网关 thinking 的模式与预算阈值同样可以在设置页保存（settings 表
 * ai_thinking_mode / ai_thinking_min_max_tokens），优先级：
 * DB 设置 > 容器 env（AI_THINKING_MODE / AI_THINKING_MIN_MAX_TOKENS）> 代码默认（off / 1024）。
 * 空串表示「未设置，跟随 env」；直读 DB、无缓存，保存后对下一个请求立即生效。
 */
export const AI_THINKING_MODES = ['off', 'passthrough'];
export const AI_THINKING_MIN_MAX_TOKENS_DEFAULT = 1024;

/*
 * 访问日志保留天数（settings 表 log_retention_days，1.13.0）。
 * '' / 缺失 / 非法 = 默认 90 天；合法范围 7-365 的整数，越界静默忽略。
 * 只影响访问日志；操作日志固定 365 天（AUDIT_RETENTION_DAYS）。
 */
export const LOG_RETENTION_DAYS_DEFAULT = 90;
export const LOG_RETENTION_DAYS_MIN = 7;
export const LOG_RETENTION_DAYS_MAX = 365;

/*
 * AI 工作台对话保留天数（settings 表 ai_workbench_retention_days，Phase 1 批次 4）。
 * 缺失 / 非法 / 越界 = 默认 90 天（读取侧回落）；合法范围 7-365 的整数，写入侧越界静默忽略。
 * 只影响工作台的会话、消息、运行行、运行事件与提案清理（ai_workbench_* 表）；
 * 每轮清理调度从设置读取，修改后下一轮生效。
 */
export const AI_WORKBENCH_RETENTION_DAYS_DEFAULT = 90;
export const AI_WORKBENCH_RETENTION_DAYS_MIN = 7;
export const AI_WORKBENCH_RETENTION_DAYS_MAX = 365;

/*
 * D2 订阅体检设置（1.22.0）。只增不改：新键缺失时按默认值工作，
 * 旧库无需迁移。范围与产品口径一致：
 * - 自动体检默认开启，间隔 6/12/24 小时（默认 6，最短 6）；
 * - 已用流量 ≥ 50-95%（默认 80）或剩余 ≤ 1-30 天（默认 7）时提醒。
 */
export const CHECK_INTERVAL_HOURS = [6, 12, 24];
export const CHECK_FLOW_THRESHOLD_DEFAULT = 80;
export const CHECK_EXPIRE_DAYS_DEFAULT = 7;
export const NOTIFY_DEDUPE_MINUTES_DEFAULT = 10;
export const RESOURCE_CHANGE_COOLDOWN_HOURS_DEFAULT = 6;
export const RESOURCE_CHANGE_COOLDOWN_HOURS_MIN = 1;
export const RESOURCE_CHANGE_COOLDOWN_HOURS_MAX = 168;

/*
 * 聚合到期提醒提前天数（4.5.0）。全局设置，只对启用且带到期时间的普通聚合与
 * MCP 聚合生效；缺失/非法回落默认 7 天，合法范围 1–60 的整数天。
 * 修改后下一轮到期扫描对已存在记录生效（不逐聚合配置）。
 */
export const AGGREGATE_EXPIRY_REMINDER_DAYS_DEFAULT = 7;
export const AGGREGATE_EXPIRY_REMINDER_DAYS_MIN = 1;
export const AGGREGATE_EXPIRY_REMINDER_DAYS_MAX = 60;

/*
 * D3 书源体检设置（1.24.0）。只增不改：缺省自动体检关闭、间隔 24 小时。
 * 新键 book_source_check_auto / book_source_check_interval_hours。
 */
export const BOOK_SOURCE_CHECK_INTERVAL_HOURS = [24, 72, 168];
export const BOOK_SOURCE_CHECK_INTERVAL_DEFAULT = 24;

/*
 * D6 版本保留策略（1.27.0）。默认每资源保留最近 50 个版本或 180 天，
 * 先到者为准；可配置 10-200 个 / 30-365 天。缺失或旧库非法值回落到默认，
 * 不影响旧数据读写。清理由 versions 模块负责，设置只保存数字。
 */
export const VERSION_RETENTION_COUNT_DEFAULT = 50;
export const VERSION_RETENTION_DAYS_DEFAULT = 180;
export const VERSION_RETENTION_COUNT_MIN = 10;
export const VERSION_RETENTION_COUNT_MAX = 200;
export const VERSION_RETENTION_DAYS_MIN = 30;
export const VERSION_RETENTION_DAYS_MAX = 365;

/*
 * 页面底部备案信息（settings 表 icp_number / police_number，1.13.2）。
 * 两个字段都是纯展示文本：去首尾空白、折叠换行，并限制长度避免写入超长内容。
 * 空串 = 不展示；保存后无需重启，下一次页面渲染即生效。
 */
export const FILING_NUMBER_MAX_LENGTH = 64;
