/* 书源体检常量/标签（复制旧表，值不变）。 */
export const BOOK_SOURCE_CHECK_MAX_SOURCES = 200;
export const BOOK_SOURCE_CHECK_MAX_REQUESTS = 800;
export const BOOK_SOURCE_EXPIRE_DAYS = 30;
export const BOOK_SOURCE_CHECK_HISTORY_LIMIT = 10;

/** 书源体检域计时参数（DEFAULT_TIMING 的合并/覆盖契约）。 */
export interface BookSourceTiming {
  requestTimeoutMs: number;
  sourceBudgetMs: number;
  runBudgetMs: number;
  retryDelayMs: number;
  hostIntervalMs: number;
  manualCooldownMs: number;
  singleCooldownMs: number;
}

export const STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  pass: '通过',
  suspect: '疑似失效',
  unknown: '未知',
  unchecked: '未体检',
  disabled: '不参与',
});

export const REASON_META: Readonly<Record<string, { label: string; status: string }>> =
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
    no_probe_target: { label: '没有可探测的 http(s) 地址', status: 'unknown' },
    l2_unbuildable: { label: '搜索地址无法构造', status: 'unknown' },
    l1_failed_l2_ok: { label: '首页失败但搜索可达', status: 'unknown' },
    cancelled: { label: '已取消', status: 'unknown' },
    incomplete: { label: '未完成（总超时/中断）', status: 'unknown' },
    resource_parse_error: { label: '合集内容无法解析', status: 'unknown' },
  });

export const DEFAULT_TIMING: Readonly<BookSourceTiming> = Object.freeze({
  requestTimeoutMs: 10 * 1000,
  sourceBudgetMs: 30 * 1000,
  runBudgetMs: 5 * 60 * 1000,
  retryDelayMs: 2000,
  hostIntervalMs: 1000,
  manualCooldownMs: 5 * 60 * 1000,
  singleCooldownMs: 5 * 60 * 1000,
});

export function statusLabel(status: string): string {
  return STATUS_LABELS[status] || '未知';
}

export function reasonLabel(reasonCode: string): string {
  return REASON_META[reasonCode]?.label || '';
}

export { clampText } from '../../../shared/string.js';
