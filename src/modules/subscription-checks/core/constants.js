/*
 * 订阅体检常量（S6-6b-2 自 src/subscription-checks.js 移出）。
 * 超时/冷却/预算/自动调度/并发/历史/运行状态 TTL/设置键与标签表与 base 逐字一致。
 */
export const DEFAULT_SUBSCRIPTION_UA = 'clash.meta/v1.19.33';
export const PROBE_TIMEOUT_MS = 10 * 1000;
// 手动体检不限频（2026-11-28 用户反馈）；同一订阅仍由 activeNames 409 并发保护。
// 自动体检按 intervalHours 独立调度，不读该值。
export const MANUAL_COOLDOWN_MS = 0;
export const RUN_ALL_BUDGET_MS = 90 * 1000;
export const AUTO_INITIAL_DELAY_MS = 60 * 1000;
export const AUTO_TICK_MS = 60 * 1000;
export const CONCURRENCY = 3;
export const HISTORY_LIMIT = 100;
export const HISTORY_DAYS = 90;
export const RUN_STATE_TTL_MS = 10 * 60 * 1000;
/** 历史设置键：手动限频已移除（2026-11-28），仅保留键名供旧数据识别。 */
export const LAST_RUN_ALL_KEY = 'subscription_check_all_started_at';
export const LAST_AUTO_KEY = 'subscription_check_auto_last_at';

export const STATUS_LABELS = {
  ok: '正常',
  failed: '失败',
  unknown: '未知',
  local: '本地',
};

export const ERROR_KIND_LABELS = {
  dns: 'DNS 解析失败',
  tls: 'TLS 握手失败',
  connect: '连接失败',
  timeout: '连接超时',
  http_4xx: 'HTTP 4xx',
  http_5xx: 'HTTP 5xx',
  redirects: '重定向次数过多',
  too_large: '响应过大',
  blocked_private: '已被安全策略阻止（内网/本机）',
  invalid_url: '订阅地址无效',
  engine_unavailable: '订阅引擎未就绪',
  incomplete: '未完成',
  secret_unavailable: '配置不可用',
};
