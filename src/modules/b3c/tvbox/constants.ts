/* TVBox 体检常量/标签（复制旧表）。 */
export const TVBOX_CHECK_MAX_RESOURCES = 50;
export const TVBOX_CHECK_MAX_REQUESTS = 1200;
export const TVBOX_CHECK_MAX_TARGETS = 1000;
export const TVBOX_CHECK_HISTORY_LIMIT = 200;
export const TVBOX_CHECK_RETENTION_DAYS = 90;
export const TVBOX_LIVE_CACHE_TTL_MS = 24 * 3600 * 1000;
export const TVBOX_SAMPLE_PER_LIST = 20;
export const TVBOX_SAMPLE_MAX = 100;
export const TVBOX_CHANNEL_STORE_LIMIT = 100;
export const DEFAULT_TVBOX_UA = 'Sub-Deck-HealthCheck/1.0';

export const STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  pass: '通过',
  suspect: '疑似失效',
  unknown: '未知',
  unchecked: '未体检',
  untested: '未抽检',
  disabled: '不参与',
});

export const TARGET_TYPE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  site: '站点接口',
  live: '直播列表',
  multirepo: '多仓子源',
});

export const TVBOX_REASON_META: Readonly<Record<string, { label: string; status: string }>> =
  Object.freeze({
    dns_error: { label: 'DNS 解析失败', status: 'suspect' },
    tls_error: { label: 'TLS 握手失败', status: 'suspect' },
    connect_error: { label: '连接失败', status: 'suspect' },
    connect_timeout: { label: '连接超时', status: 'suspect' },
    redirects: { label: '重定向次数过多', status: 'suspect' },
    http_404: { label: '页面不存在（404）', status: 'suspect' },
    http_410: { label: '页面已删除（410）', status: 'suspect' },
    http_5xx: { label: '服务器错误（5xx）', status: 'suspect' },
    http_401: { label: '需要登录（401）', status: 'unknown' },
    http_403: { label: '拒绝访问（403）', status: 'unknown' },
    rate_limited: { label: '请求过于频繁（429）', status: 'unknown' },
    http_4xx: { label: '其他客户端错误（4xx）', status: 'unknown' },
    http_3xx: { label: '其他重定向（3xx）', status: 'unknown' },
    redirect_error: { label: '重定向地址缺失或无效', status: 'unknown' },
    empty_body: { label: '响应为空', status: 'unknown' },
    login_or_captcha: { label: '登录页 / 验证码', status: 'unknown' },
    js_challenge: { label: 'JS / WAF 挑战', status: 'unknown' },
    blocked_private: { label: '内网 / 本机地址已阻止', status: 'unknown' },
    invalid_url: { label: '地址无效', status: 'unknown' },
    no_channels: { label: '未解析到频道', status: 'unknown' },
    parse_error: { label: '内容解析失败', status: 'unknown' },
    resource_parse_error: { label: '资源内容无法解析', status: 'unknown' },
    cancelled: { label: '已取消', status: 'unknown' },
    incomplete: { label: '未完成（总超时/中断）', status: 'unknown' },
  });

/** 体检计时参数（7 项，值冻结；注入覆盖与活引用语义不变）。 */
export interface TvboxTiming {
  requestTimeoutMs: number;
  targetBudgetMs: number;
  runBudgetMs: number;
  previewBudgetMs: number;
  retryDelayMs: number;
  hostIntervalMs: number;
  channelTimeoutMs: number;
}

export const DEFAULT_TIMING: TvboxTiming = Object.freeze({
  requestTimeoutMs: 10 * 1000,
  targetBudgetMs: 30 * 1000,
  runBudgetMs: 5 * 60 * 1000,
  previewBudgetMs: 20 * 1000,
  retryDelayMs: 2000,
  hostIntervalMs: 1000,
  channelTimeoutMs: 10 * 1000,
});

export function tvboxStatusLabel(status: string): string {
  return STATUS_LABELS[status] || '未知';
}

export function tvboxReasonLabel(reasonCode: string): string {
  return TVBOX_REASON_META[reasonCode]?.label || '';
}

export function tvboxTargetTypeLabel(type: string): string {
  return TARGET_TYPE_LABELS[type] || '';
}

export { clampText } from '../../../shared/string.js';
