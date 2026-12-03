// 通知域常量（S6-6b-1 自 src/notifications.js 搬入）。
import { SIGNATURE_HEADER, TIMESTAMP_HEADER } from './shared-deps.js';

export const NOTIFICATION_TYPES = ['feishu', 'pushplus', 'webhook', 'ntfy', 'bark', 'gotify'];
export const NOTIFICATION_EVENTS = [
  'source_sync_failed',
  'subscription_threshold',
  'book_source_check_failed',
  'ai_gateway_error_burst',
  'tvbox_check_failed',
  'mcp_check_failed',
  'mcp_tools_changed',
  'ai_budget_alert',
  'service_down',
  'service_recovered',
];
export const NOTIFICATION_MAX_CHANNELS = 10;
export const LEGACY_TYPE_LABEL = '旧类型（已下线）';
export const FEISHU_WEBHOOK_PREFIX = 'https://open.feishu.cn/open-apis/bot/v2/hook/';
export const NTFY_OFFICIAL_HOST = 'ntfy.sh';
export const BARK_OFFICIAL_HOST = 'api.day.app';
export const DELIVERY_RETENTION_DAYS = 30;
export const RESERVED_WEBHOOK_HEADERS = [
  SIGNATURE_HEADER.toLowerCase(),
  TIMESTAMP_HEADER.toLowerCase(),
];

export const EVENT_LABELS = {
  source_sync_failed: '来源同步失败',
  subscription_threshold: '订阅阈值',
  book_source_check_failed: '书源大面积失效',
  ai_gateway_error_burst: 'AI 网关批量报错',
  tvbox_check_failed: 'TVBox 体检失败',
  mcp_check_failed: 'MCP 巡检失败',
  mcp_tools_changed: 'MCP 工具变更',
  ai_budget_alert: 'AI 预算告警',
  service_down: '服务离线',
  service_recovered: '服务恢复',
  test: '测试',
};

export const TYPE_LABELS = {
  feishu: '飞书群机器人',
  pushplus: 'PushPlus',
  webhook: 'Webhook',
  ntfy: 'ntfy',
  bark: 'Bark',
  gotify: 'Gotify',
};
