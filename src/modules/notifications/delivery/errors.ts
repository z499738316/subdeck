/*
 * 通知投递错误映射（S4-15 自 src/notifications.js 原样移出）。
 * ERROR_MESSAGES 与 classify* 为投递域私有；errorReason 经根门面 re-export
 * 保持公共导出（测试通知 runTest 与投递域共用同一实现）。
 */
interface ErrorLike {
  name?: unknown;
  message?: unknown;
  code?: unknown;
  cause?: ErrorLike | null;
}

const ERROR_MESSAGES: Readonly<Record<string, string>> = {
  timeout: '连接超时',
  dns: 'DNS 解析失败',
  tls: 'TLS 握手失败',
  connect: '连接失败',
  redirects: '重定向过多',
  too_large: '响应过大',
  blocked_private: '已被安全策略阻止（内网/本机）',
  invalid_url: '地址无效',
  invalid_response: '响应格式错误',
  auth: '认证失败',
  smtp: 'SMTP 服务器拒绝',
  secret_unavailable: '配置不可用，请重新填写',
  duplicate: '10 分钟内重复',
  queue_full: '队列已满',
  disabled: '渠道停用',
  not_subscribed: '未订阅该事件',
  deleted: '渠道已删除',
};

export { ERROR_MESSAGES };

export function errorReason(kind: string, { status = 0 }: { status?: number } = {}): string {
  if (kind === 'http_4xx' || kind === 'http_5xx') {
    return status ? `HTTP ${status}` : 'HTTP 错误';
  }
  return ERROR_MESSAGES[kind] || '发送失败';
}

export function classifyFetchError(err: unknown): string {
  const view = err as ErrorLike | null | undefined;
  const cause = view?.cause || view;
  const code = String(cause?.code || view?.code || '').toUpperCase();
  if (view?.name === 'AbortError' || view?.name === 'TimeoutError') return 'timeout';
  if (code.includes('ENOTFOUND') || code.includes('EAI_AGAIN')) return 'dns';
  if (
    code.includes('CERT') ||
    code.includes('TLS') ||
    code.includes('SSL') ||
    code === 'EPROTO' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT'
  ) {
    return 'tls';
  }
  return 'connect';
}

export function classifySafeUrlError(err: unknown): string {
  const view = err as ErrorLike | null | undefined;
  const message = String(view?.message || '');
  if (message.includes('内网') || message.includes('本地网络')) return 'blocked_private';
  if (message.includes('不合法') || message.includes('只支持') || message.includes('账号密码')) {
    return 'invalid_url';
  }
  if (message.includes('无法解析')) return 'dns';
  return 'invalid_url';
}

const RETRYABLE_WEBHOOK_KINDS: ReadonlySet<string> = new Set([
  'http_5xx',
  'timeout',
  'dns',
  'connect',
  'tls',
]);
const RETRYABLE_SMTP_KINDS: ReadonlySet<string> = new Set(['timeout', 'dns', 'connect']);

/** 投递失败是否可重试（AC-01）：Webhook 5xx/超时/DNS/连接/TLS；SMTP 连接/超时/4xx 临时。 */
export function isRetryableFailure(
  result: { ok?: boolean; kind?: string; status?: number } | null | undefined,
  channelType?: string,
): boolean {
  if (!result || result.ok) return false;
  const kind = String(result.kind || '');
  if (channelType === 'email') {
    if (RETRYABLE_SMTP_KINDS.has(kind)) return true;
    if (kind === 'smtp') {
      const status = Number(result.status) || 0;
      return status >= 400 && status < 500;
    }
    return false;
  }
  return RETRYABLE_WEBHOOK_KINDS.has(kind);
}
